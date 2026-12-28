from __future__ import annotations

from typing import Any

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

LABELLED_EXAMPLES: list[tuple[str, str]] = [
    ("overflowing garbage pile near market loading lane", "Solid waste"),
    ("missed waste pickup and trash left on the street", "Solid waste"),
    ("open rubbish bags beside the bus stop", "Solid waste"),
    ("garbage bin overflowing after the market closed", "Solid waste"),
    ("waste collection vehicle skipped our lane", "Solid waste"),
    ("debris and solid waste blocking the footpath", "Solid waste"),
    ("trash pile has not been cleared for several days", "Solid waste"),
    ("dumped waste near the public market entrance", "Solid waste"),
    ("storm drain is clogged with silt and plastic", "Blocked drain"),
    ("drain overflowing after heavy rain at the crossing", "Blocked drain"),
    ("blocked drainage inlet causing water to back up", "Blocked drain"),
    ("open drain is choked near the school gate", "Blocked drain"),
    ("stormwater drain cover is blocked by leaves", "Blocked drain"),
    ("sewer and roadside drain overflowing onto the road", "Blocked drain"),
    ("rainwater cannot flow through the drain", "Blocked drain"),
    ("drainage channel full of waste and stagnant flow", "Blocked drain"),
    ("large pothole on the road near the bus shelter", "Road damage"),
    ("broken road surface and loose asphalt at junction", "Road damage"),
    ("pavement is cracked and unsafe for pedestrians", "Road damage"),
    ("deep pothole formed after the rain", "Road damage"),
    ("footpath tiles are broken outside the market", "Road damage"),
    ("damaged road edge near the school crossing", "Road damage"),
    ("uneven pavement causing a trip hazard", "Road damage"),
    ("road surface has sunk near the manhole", "Road damage"),
    ("waterlogging on the street after rainfall", "Stagnant water"),
    ("standing water collecting at the low point", "Stagnant water"),
    ("stagnant water remains near the bus stop", "Stagnant water"),
    ("puddle is not draining and mosquitoes are present", "Stagnant water"),
    ("water has pooled outside houses after the storm", "Stagnant water"),
    ("flooded footpath with standing rainwater", "Stagnant water"),
    ("waterlogging around the underpass entrance", "Stagnant water"),
    ("stagnant water near the open plot", "Stagnant water"),
    ("streetlight is not working at the junction", "Streetlight"),
    ("dark patch because the lamp post is broken", "Streetlight"),
    ("street lamp flickers and goes off at night", "Streetlight"),
    ("road remains unlit after the light failed", "Streetlight"),
    ("broken street light near the park gate", "Streetlight"),
    ("lamp post has no power and the lane is dark", "Streetlight"),
    ("streetlight outage beside the bus stand", "Streetlight"),
    ("public lighting fixture is damaged", "Streetlight"),
]

_vectorizer = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words="english")
_train_text = [text for text, _ in LABELLED_EXAMPLES]
_train_labels = [label for _, label in LABELLED_EXAMPLES]
_train_vectors = _vectorizer.fit_transform(_train_text)
_classifier = LogisticRegression(max_iter=1000, class_weight="balanced", random_state=17, C=4.0)
_classifier.fit(_train_vectors, _train_labels)


def classify_report(text: str) -> dict[str, Any]:
    cleaned = text.strip()
    if len(cleaned) < 5:
        raise ValueError("Enter a little more detail before classifying.")
    vector = _vectorizer.transform([cleaned])
    probabilities = _classifier.predict_proba(vector)[0]
    ranked = sorted(zip(_classifier.classes_, probabilities), key=lambda pair: pair[1], reverse=True)
    return {
        "category": ranked[0][0],
        "confidence": round(float(ranked[0][1]), 4),
        "alternatives": [{"category": label, "confidence": round(float(probability), 4)} for label, probability in ranked[1:3]],
        "model": "TF-IDF + Logistic Regression",
        "trainingNote": "Synthetic labels only; model score is uncalibrated and needs human review.",
    }
