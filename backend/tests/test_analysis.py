import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.analysis import analyze_scenario
from app.classifier import classify_report


ROOT = Path(__file__).resolve().parents[2]


class PrototypeAnalysisTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with (ROOT / "backend" / "app" / "demo_scenario.json").open(encoding="utf-8") as file:
            cls.scenario = json.load(file)

    def test_evidence_queue_beats_reports_only_on_seed_scenario(self):
        metrics = analyze_scenario(self.scenario, 5)["metrics"]
        self.assertGreater(metrics["nagrikPrecision"], metrics["baselinePrecision"])
        self.assertLess(metrics["nagrikRecallGap"], metrics["baselineRecallGap"])

    def test_synthetic_duplicate_and_spatial_benchmarks_are_present(self):
        result = analyze_scenario(self.scenario, 5)
        self.assertGreater(result["metrics"]["duplicateF1"], 0.85)
        self.assertLess(result["metrics"]["duplicateF1"], 1.0)
        self.assertGreaterEqual(len(result["spatialClusters"]), 1)

    def test_tfidf_logistic_regression_returns_a_reviewable_suggestion(self):
        result = classify_report("Overflowing garbage bags outside the market loading lane")
        self.assertEqual(result["category"], "Solid waste")
        self.assertGreater(result["confidence"], 0.5)
        self.assertIn("human review", result["trainingNote"])


if __name__ == "__main__":
    unittest.main()
