from __future__ import annotations

import re
import math
from collections import defaultdict
from typing import Any

from sklearn.cluster import DBSCAN


def clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def text_jaccard(left: str, right: str) -> float:
    token_pattern = re.compile(r"[a-z0-9]{3,}")
    left_tokens = set(token_pattern.findall(left.lower()))
    right_tokens = set(token_pattern.findall(right.lower()))
    union = left_tokens | right_tokens
    return len(left_tokens & right_tokens) / len(union) if union else 0.0


def score_areas(areas: list[dict[str, Any]], reports: list[dict[str, Any]]) -> list[dict[str, Any]]:
    scored = []
    reports_by_area: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for report in reports:
        reports_by_area[report["areaId"]].append(report)

    for area in areas:
        local_reports = reports_by_area[area["id"]]
        max_severity = max((int(report["severity"]) for report in local_reports), default=0) / 5
        unique_categories = len({report["category"] for report in local_reports})
        need_evidence = (
            float(area["marketPressure"]) * 0.32
            + float(area["assetRisk"]) * 0.28
            + float(area["rainExposure"]) * 0.2
            + float(area["fieldSignal"]) * 0.2
        )
        report_evidence = clamp(max_severity * 0.62 + min(unique_categories, 3) / 3 * 0.38) if local_reports else 0.0
        reporting_gap = 1 - float(area["reportingAccess"])
        priority = clamp(need_evidence * 0.65 + report_evidence * 0.2 + reporting_gap * 0.15)
        baseline_score = len(local_reports) * 0.75 + max_severity * 0.25 if local_reports else 0.0
        confidence = clamp(float(area["osmCoverage"]))
        scored.append({
            "area": area,
            "reports": local_reports,
            "needEvidence": round(need_evidence, 4),
            "reportEvidence": round(report_evidence, 4),
            "reportingGap": round(reporting_gap, 4),
            "score": round(priority, 4),
            "baselineScore": round(baseline_score, 4),
            "confidence": round(confidence, 4),
        })
    return scored


def find_duplicate_groups(reports: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id = {report["id"]: report for report in reports}
    unseen = set(by_id)
    groups: list[dict[str, Any]] = []

    while unseen:
        seed_id = next(iter(unseen))
        stack = [by_id[seed_id]]
        members = {seed_id}
        unseen.remove(seed_id)
        strongest_similarity = 0.0
        while stack:
            current = stack.pop()
            for candidate_id in list(unseen):
                candidate = by_id[candidate_id]
                same_topic = current["category"] == candidate["category"]
                same_place = current["areaId"] == candidate["areaId"]
                close_in_time = abs(int(current["daysAgo"]) - int(candidate["daysAgo"])) <= 7
                similarity = text_jaccard(current["text"], candidate["text"])
                likely_duplicate = same_topic and close_in_time and (same_place or similarity >= 0.42)
                if likely_duplicate:
                    strongest_similarity = max(strongest_similarity, similarity)
                    members.add(candidate_id)
                    unseen.remove(candidate_id)
                    stack.append(candidate)
        member_reports = sorted((by_id[item] for item in members), key=lambda report: int(report["daysAgo"]))
        groups.append({
            "key": "-".join(sorted(members)),
            "reports": member_reports,
            "isDuplicate": len(member_reports) > 1,
            "similarity": round(strongest_similarity, 4),
        })
    return sorted(groups, key=lambda group: (not group["isDuplicate"], -len(group["reports"]), group["key"]))


def _pair_key(left: str, right: str) -> str:
    return "::".join(sorted((left, right)))


def duplicate_f1(reports: list[dict[str, Any]], groups: list[dict[str, Any]]) -> float:
    truth_groups: dict[str, list[str]] = defaultdict(list)
    for report in reports:
        group_key = report.get("duplicateTruthGroup")
        if group_key:
            truth_groups[group_key].append(report["id"])

    truth_pairs: set[str] = set()
    for members in truth_groups.values():
        for index, left in enumerate(members):
            for right in members[index + 1:]:
                truth_pairs.add(_pair_key(left, right))

    predicted_pairs: set[str] = set()
    for group in groups:
        if not group["isDuplicate"]:
            continue
        members = [report["id"] for report in group["reports"]]
        for index, left in enumerate(members):
            for right in members[index + 1:]:
                predicted_pairs.add(_pair_key(left, right))

    if not truth_pairs and not predicted_pairs:
        return 1.0
    true_positive = len(truth_pairs & predicted_pairs)
    precision = true_positive / len(predicted_pairs) if predicted_pairs else 0.0
    recall = true_positive / len(truth_pairs) if truth_pairs else 0.0
    return 2 * precision * recall / (precision + recall) if precision + recall else 0.0


def spatial_clusters(areas: list[dict[str, Any]], reports: list[dict[str, Any]]) -> list[dict[str, Any]]:
    areas_with_reports = {report["areaId"] for report in reports}
    area_by_id = {area["id"]: area for area in areas}
    locations = [area_by_id[area_id] for area_id in areas_with_reports if area_id in area_by_id]
    if len(locations) < 2:
        return []

    has_coordinates = all(isinstance(area.get("latitude"), (int, float)) and isinstance(area.get("longitude"), (int, float)) for area in locations)
    has_grid = all(isinstance(area.get("row"), (int, float)) and isinstance(area.get("col"), (int, float)) for area in locations)
    if has_coordinates:
        lat_origin = sum(float(area["latitude"]) for area in locations) / len(locations)
        lon_scale = 111.0 * max(0.1, abs(math.cos(math.radians(lat_origin))))
        points = [[float(area["longitude"]) * lon_scale, float(area["latitude"]) * 111.0] for area in locations]
        epsilon = 0.35
        unit = "km"
    elif has_grid:
        points = [[float(area["col"]), float(area["row"])] for area in locations]
        epsilon = 1.45
        unit = "grid steps"
    else:
        return []

    labels = DBSCAN(eps=epsilon, min_samples=2).fit_predict(points)
    area_reports: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for report in reports:
        area_reports[report["areaId"]].append(report)
    clusters: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for area, label in zip(locations, labels):
        if int(label) >= 0:
            clusters[int(label)].append(area)

    result = []
    for index, members in enumerate(sorted(clusters.values(), key=lambda items: min(item["id"] for item in items)), 1):
        area_ids = [area["id"] for area in members]
        cluster_reports = [report for area_id in area_ids for report in area_reports[area_id]]
        result.append({
            "id": f"SP-{index:02d}",
            "areaIds": area_ids,
            "areaNames": [area["name"] for area in members],
            "reportCount": len(cluster_reports),
            "issueTypes": sorted({report["category"] for report in cluster_reports}),
            "method": "DBSCAN",
            "distanceUnit": unit,
        })
    return result


def _rank(scored: list[dict[str, Any]], score_key: str) -> list[dict[str, Any]]:
    return sorted(scored, key=lambda item: (-item[score_key], item["area"]["name"].casefold()))


def _group_recall(top: list[dict[str, Any]], all_scored: list[dict[str, Any]], truth_ids: set[str], low_access: bool) -> float:
    group = [item for item in all_scored if (float(item["area"]["reportingAccess"]) < 0.5) == low_access and item["area"]["id"] in truth_ids]
    if not group:
        return 0.0
    selected = {item["area"]["id"] for item in top}
    return sum(1 for item in group if item["area"]["id"] in selected) / len(group)


def analyze_scenario(scenario: dict[str, Any], top_k: int = 5) -> dict[str, Any]:
    areas = scenario["areas"]
    reports = scenario["reports"]
    missions = scenario.get("missions", [])
    scored = score_areas(areas, reports)
    by_volume = _rank(scored, "baselineScore")
    by_evidence = _rank(scored, "score")
    baseline_top = by_volume[:top_k]
    nagrik_top = by_evidence[:top_k]
    truth_ids = {area["id"] for area in areas if area.get("groundTruth")}
    baseline_hits = sum(1 for item in baseline_top if item["area"]["id"] in truth_ids)
    nagrik_hits = sum(1 for item in nagrik_top if item["area"]["id"] in truth_ids)
    baseline_low = _group_recall(baseline_top, scored, truth_ids, True)
    baseline_high = _group_recall(baseline_top, scored, truth_ids, False)
    nagrik_low = _group_recall(nagrik_top, scored, truth_ids, True)
    nagrik_high = _group_recall(nagrik_top, scored, truth_ids, False)
    groups = find_duplicate_groups(reports)
    completed = sum(1 for mission in missions if mission["status"] == "verified")

    return {
        "topK": top_k,
    "scoredAreas": scored,
        "duplicateGroups": groups,
        "spatialClusters": spatial_clusters(areas, reports),
        "rankings": {
            "reportsOnly": [item["area"]["id"] for item in by_volume],
            "nagrikLens": [item["area"]["id"] for item in by_evidence],
        },
        "metrics": {
            "k": top_k,
            "truthCount": len(truth_ids),
            "baselinePrecision": baseline_hits / top_k,
            "baselineRecall": baseline_hits / len(truth_ids) if truth_ids else 0.0,
            "nagrikPrecision": nagrik_hits / top_k,
            "nagrikRecall": nagrik_hits / len(truth_ids) if truth_ids else 0.0,
            "baselineLowAccessRecall": baseline_low,
            "baselineHighAccessRecall": baseline_high,
            "nagrikLowAccessRecall": nagrik_low,
            "nagrikHighAccessRecall": nagrik_high,
            "baselineRecallGap": abs(baseline_low - baseline_high),
            "nagrikRecallGap": abs(nagrik_low - nagrik_high),
            "duplicateF1": duplicate_f1(reports, groups),
            "verifiedRate": completed / len(missions) if missions else 0.0,
            "baselineTop": baseline_top,
            "nagrikTop": nagrik_top,
            "truthCount": len(truth_ids),
        },
    }
