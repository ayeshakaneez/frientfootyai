"""Feature switches shared by the app and backend."""

from fastapi import APIRouter

from feature_flags import load_feature_details, visible_event_types

router = APIRouter(prefix="/api/features", tags=["features"])


@router.get("")
def list_features():
    """Read features.yaml on each request so edits take effect without a restart."""
    details, warnings = load_feature_details()
    # A screen can check flags["detect_goals"] without looking through all the labels.
    flags = {}
    for feature in details:
        name = feature["key"]
        flags[name] = feature["enabled"]

    event_types = visible_event_types(flags)
    return {
        "features": details,
        "flags": flags,
        "visible_event_types": event_types,
        "warnings": warnings,
    }
