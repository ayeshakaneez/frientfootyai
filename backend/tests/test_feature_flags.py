"""features.yaml: parsing, defaults, and what each switch does to a job."""

import tempfile
import unittest
from itertools import product
from pathlib import Path

from feature_flags import FEATURES, FEATURES_FILE, load_feature_details, load_features, visible_event_types
from main import apply_name_switches, describe_event
from pipeline_config import PipelineConfig

DEFAULTS = {feature.key: feature.default for feature in FEATURES}


def _write(text):
    folder = tempfile.mkdtemp()
    path = Path(folder) / "features.yaml"
    path.write_text(text, encoding="utf-8")
    return path


class LoadFeaturesTests(unittest.TestCase):
    def test_authentication_only_changes_the_account_switch(self):
        self.assertTrue(DEFAULTS["authentication"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value, expected in [("yes", True), ("no", False), ("invalid", True)]:
                path.write_text(f"authentication:\n  enabled: {value}\n", encoding="utf-8")
                flags = load_features(path, log=False)
                self.assertEqual(flags, dict(DEFAULTS, authentication=expected))
                self.assertEqual(visible_event_types(flags), visible_event_types(DEFAULTS))

    def test_guest_favorites_are_independent_of_account_favorites(self):
        self.assertFalse(DEFAULTS["guest_favorites_backend"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value in ("yes", "no"):
                path.write_text(f"guest_favorites_backend:\n  enabled: {value}\n", encoding="utf-8")
                flags = load_features(path, log=False)
                self.assertEqual(flags, dict(DEFAULTS, guest_favorites_backend=value == "yes"))

    def test_database_and_browser_favorites_are_independent(self):
        self.assertFalse(DEFAULTS["favorite_matches_backend"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for browser, backend in [("yes", "no"), ("no", "yes"), ("yes", "yes"), ("no", "no")]:
                path.write_text(
                    f"favorite_matches:\n  enabled: {browser}\n"
                    f"favorite_matches_backend:\n  enabled: {backend}\n",
                    encoding="utf-8",
                )
                flags = load_features(path, log=False)
                self.assertEqual(flags["favorite_matches"], browser == "yes")
                self.assertEqual(flags["favorite_matches_backend"], backend == "yes")

    def test_favorites_and_match_deletion_are_independent(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for favorites in ("yes", "no"):
                for deletion in ("yes", "no"):
                    path.write_text(
                        f"favorite_matches:\n  enabled: {favorites}\n"
                        f"delete_match:\n  enabled: {deletion}\n",
                        encoding="utf-8",
                    )
                    flags = load_features(path, log=False)
                    self.assertEqual(flags["favorite_matches"], favorites == "yes")
                    self.assertEqual(flags["delete_match"], deletion == "yes")

    def test_delete_match_can_be_disabled_without_hiding_history_events(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value in ("yes", "no"):
                path.write_text(f"delete_match:\n  enabled: {value}\n", encoding="utf-8")
                flags = load_features(path, log=False)
                self.assertEqual(flags["delete_match"], value == "yes")
                self.assertTrue(flags["show_history_events"])

    def test_photo_page_switch_is_independent_of_performance(self):
        self.assertTrue(DEFAULTS["player_reference_images"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value in ("yes", "no"):
                path.write_text(f"player_reference_images:\n  enabled: {value}\n", encoding="utf-8")
                flags = load_features(path, log=False)
                self.assertEqual(flags["player_reference_images"], value == "yes")
                self.assertTrue(flags["player_performance"])

    def test_the_shipped_file_parses_without_warnings_and_matches_todays_behaviour(self):
        details, warnings = load_feature_details(FEATURES_FILE)
        self.assertEqual(warnings, [])
        self.assertEqual({item["key"] for item in details}, set(DEFAULTS))
        flags = load_features(FEATURES_FILE, log=False)
        self.assertEqual(visible_event_types(flags), ["goal", "foul", "pass"])

    def test_yes_and_no_switch_features(self):
        path = _write("detect_passes:\n  enabled: yes\ndetect_fouls:\n  enabled: no\n")
        flags = load_features(path, log=False)
        self.assertTrue(flags["detect_passes"])
        self.assertFalse(flags["detect_fouls"])
        self.assertTrue(flags["detect_goals"])  # missing from the file: default

    def test_performance_sheets_are_independent_of_each_other_and_detection(self):
        self.assertTrue(DEFAULTS["player_performance"])
        self.assertTrue(DEFAULTS["team_performance"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for player, team in [("yes", "yes"), ("yes", "no"), ("no", "yes"), ("no", "no")]:
                with self.subTest(player=player, team=team):
                    path.write_text(
                        f"player_performance:\n  enabled: {player}\n"
                        f"team_performance:\n  enabled: {team}\n"
                        "show_history_events:\n  enabled: no\n"
                        "detect_passes:\n  enabled: yes\n",
                        encoding="utf-8",
                    )
                    flags = load_features(path, log=False)
                    self.assertEqual(flags["player_performance"], player == "yes")
                    self.assertEqual(flags["team_performance"], team == "yes")
                    self.assertFalse(flags["show_history_events"])
                    self.assertEqual(visible_event_types(flags), ["goal", "foul", "pass"])

    def test_home_highlight_switches_are_independent(self):
        self.assertFalse(DEFAULTS["home_highlights"])
        self.assertFalse(DEFAULTS["all_match_highlights"])
        self.assertFalse(DEFAULTS["master_highlights"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            # Try all eight combinations of the three yes/no switches.
            for home, events, master in product(("yes", "no"), repeat=3):
                path.write_text(
                    f"home_highlights:\n  enabled: {home}\n"
                    f"all_match_highlights:\n  enabled: {events}\n"
                    f"master_highlights:\n  enabled: {master}\n",
                    encoding="utf-8",
                )
                flags = load_features(path, log=False)
                self.assertEqual(flags, dict(DEFAULTS, home_highlights=home == "yes",
                                             all_match_highlights=events == "yes",
                                             master_highlights=master == "yes"))
                self.assertEqual(visible_event_types(flags), visible_event_types(DEFAULTS))

    def test_history_button_does_not_change_detected_events(self):
        for value, expected in [("yes", True), ("no", False)]:
            path = _write(f"show_history_events:\n  enabled: {value}\ndetect_passes:\n  enabled: yes\n")
            flags = load_features(path, log=False)
            self.assertEqual(flags["show_history_events"], expected)
            self.assertEqual(visible_event_types(flags), ["goal", "foul", "pass"])

    def test_performance_filters_are_independent_of_assist_detection(self):
        self.assertTrue(DEFAULTS["performance_search"])
        self.assertFalse(DEFAULTS["performance_include_assisters"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for search in ("yes", "no"):
                for assists in ("yes", "no"):
                    path.write_text(
                        f"performance_search:\n  enabled: {search}\n"
                        f"performance_include_assisters:\n  enabled: {assists}\n"
                        "assister_name:\n  enabled: no\n",
                        encoding="utf-8",
                    )
                    flags = load_features(path, log=False)
                    self.assertEqual(flags["performance_search"], search == "yes")
                    self.assertEqual(flags["performance_include_assisters"], assists == "yes")
                    self.assertFalse(flags["assister_name"])
                    self.assertEqual(visible_event_types(flags), ["goal", "foul"])

    def test_chart_switches_are_independent_of_the_performance_tables(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for team in ("yes", "no"):
                for player in ("yes", "no"):
                    path.write_text(
                        f"team_performance_chart:\n  enabled: {team}\n"
                        f"player_performance_chart:\n  enabled: {player}\n",
                        encoding="utf-8",
                    )
                    flags = load_features(path, log=False)
                    self.assertEqual(flags["team_performance_chart"], team == "yes")
                    self.assertEqual(flags["player_performance_chart"], player == "yes")
                    self.assertTrue(flags["team_performance"])
                    self.assertTrue(flags["player_performance"])
                    self.assertEqual(visible_event_types(flags), ["goal", "foul"])

    def test_initial_lists_and_charts_do_not_disable_a_selected_record(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for sheet in ("team", "player"):
                other = "player" if sheet == "team" else "team"
                for show_list, show_chart in [("no", "no"), ("yes", "no"), ("yes", "yes"), ("no", "yes")]:
                    path.write_text(
                        f"show_{sheet}s_initially:\n  enabled: {show_list}\n"
                        f"show_{sheet}_chart_initially:\n  enabled: {show_chart}\n",
                        encoding="utf-8",
                    )
                    flags = load_features(path, log=False)
                    self.assertEqual(flags[f"show_{sheet}s_initially"], show_list == "yes")
                    self.assertEqual(flags[f"show_{sheet}_chart_initially"], show_chart == "yes")
                    self.assertFalse(flags[f"show_{other}s_initially"])
                    self.assertFalse(flags[f"show_{other}_chart_initially"])
                    self.assertTrue(flags[f"{sheet}_performance_chart"])
                    self.assertTrue(flags["performance_search"])

    def test_player_team_filter_is_independent_of_the_performance_sheets(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value in ("yes", "no"):
                path.write_text(
                    f"player_team_filter:\n  enabled: {value}\n"
                    "team_performance:\n  enabled: no\n",
                    encoding="utf-8",
                )
                flags = load_features(path, log=False)
                self.assertEqual(flags["player_team_filter"], value == "yes")
                self.assertTrue(flags["player_performance"])
                self.assertFalse(flags["team_performance"])
                self.assertEqual(visible_event_types(flags), ["goal", "foul"])

    def test_full_name_mode_can_be_switched_without_disabling_the_team_filter(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value in ("yes", "no"):
                path.write_text(
                    f"player_full_name_match:\n  enabled: {value}\n"
                    "player_team_filter:\n  enabled: yes\n",
                    encoding="utf-8",
                )
                flags = load_features(path, log=False)
                self.assertEqual(flags["player_full_name_match"], value == "yes")
                self.assertTrue(flags["player_team_filter"])
                self.assertEqual(visible_event_types(flags), ["goal", "foul"])

    def test_separate_reels_follow_yaml_without_changing_detection(self):
        for value, expected in [("true", True), ("false", False), ("yes", True), ("no", False)]:
            path = _write(f"separate_goal_foul_reels:\n  enabled: {value}\n")
            flags = load_features(path, log=False)
            config = PipelineConfig.short_clip(features=flags)
            self.assertEqual(config.separate_goal_foul_reels, expected)
            self.assertEqual(config.output_events, ("goal", "foul"))
        flags = dict(DEFAULTS, separate_goal_foul_reels=True, highlight_clips=False)
        self.assertFalse(PipelineConfig.short_clip(features=flags).separate_goal_foul_reels)
        # This Desktop installation defaults to separate reels when the setting is missing.
        self.assertTrue(DEFAULTS["separate_goal_foul_reels"])
        fallback = load_features(_write("highlight_clips: yes\n"), log=False)
        self.assertTrue(PipelineConfig.short_clip(features=fallback).separate_goal_foul_reels)

    def test_a_bad_value_falls_back_to_the_default_and_warns(self):
        path = _write("detect_cards:\n  enabled: maybe\nfoo:\n  enabled: yes\n")
        details, warnings = load_feature_details(path)
        cards = next(item for item in details if item["key"] == "detect_cards")
        self.assertEqual(cards["enabled"], DEFAULTS["detect_cards"])
        self.assertTrue(any("detect_cards" in warning for warning in warnings))
        self.assertTrue(any("foo" in warning and "not a known feature" in warning for warning in warnings))

    def test_a_broken_or_missing_file_uses_every_default(self):
        self.assertEqual(load_features(_write("detect_goals: [unclosed"), log=False), DEFAULTS)
        self.assertEqual(load_features(Path(tempfile.mkdtemp()) / "none.yaml", log=False), DEFAULTS)

    def test_rebuild_note_is_reported(self):
        path = _write("detect_cards:\n  enabled: yes\n  app_rebuild_needed: yes\n")
        cards = next(item for item in load_feature_details(path)[0] if item["key"] == "detect_cards")
        self.assertTrue(cards["app_rebuild_needed"])


class ProfileTests(unittest.TestCase):
    def test_switches_reach_the_job_profile(self):
        flags = dict(DEFAULTS, detect_cards=True, detect_passes=True, passer_name=True,
                     commentary_names=False, highlight_clips=False, detect_penalties=True)
        config = PipelineConfig.short_clip(features=flags)
        self.assertEqual(config.output_events, ("goal", "foul", "yellow_card", "red_card", "penalty", "pass"))
        self.assertTrue(config.detect_cards)
        self.assertTrue(config.detect_penalties)
        self.assertTrue(config.name_pass_players)
        self.assertFalse(config.use_commentary)
        self.assertFalse(config.highlight_clips)

    def test_assist_caption_is_independent_of_detection_and_performance(self):
        self.assertFalse(DEFAULTS["show_assister_on_goal"])
        for value in ("yes", "no"):
            path = _write(
                f"show_assister_on_goal:\n  enabled: {value}\n"
                "assister_name:\n  enabled: yes\n"
                "performance_include_assisters:\n  enabled: no\n"
            )
            flags = load_features(path, log=False)
            self.assertEqual(flags["show_assister_on_goal"], value == "yes")
            self.assertTrue(PipelineConfig.short_clip(features=flags).name_assister)
            self.assertFalse(flags["performance_include_assisters"])
            self.assertEqual(visible_event_types(flags), ["goal", "foul"])

    def test_summary_team_chips_only_change_the_layout(self):
        self.assertFalse(DEFAULTS["summary_team_chips"])
        for filtering in ("yes", "no"):
            for chips in ("yes", "no"):
                path = _write(
                    f"summary_team_filter:\n  enabled: {filtering}\n"
                    f"summary_team_chips:\n  enabled: {chips}\n"
                )
                flags = load_features(path, log=False)
                self.assertEqual(flags["summary_team_filter"], filtering == "yes")
                self.assertEqual(flags["summary_team_chips"], chips == "yes")
                self.assertEqual(visible_event_types(flags), visible_event_types(DEFAULTS))

    def test_summary_team_filter_does_not_change_detection(self):
        self.assertFalse(DEFAULTS["summary_team_filter"])
        for value in ("yes", "no"):
            flags = load_features(_write(f"summary_team_filter:\n  enabled: {value}\n"), log=False)
            self.assertEqual(flags, dict(DEFAULTS, summary_team_filter=value == "yes"))
            self.assertEqual(visible_event_types(flags), visible_event_types(DEFAULTS))

    def test_saving_written_summaries_is_independent_of_team_filters_and_detection(self):
        self.assertTrue(DEFAULTS["save_written_summary"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "features.yaml"
            for value in ("yes", "no"):
                path.write_text(f"save_written_summary:\n  enabled: {value}\n", encoding="utf-8")
                flags = load_features(path, log=False)
                self.assertEqual(flags, dict(DEFAULTS, save_written_summary=value == "yes"))
                self.assertEqual(visible_event_types(flags), visible_event_types(DEFAULTS))

    def test_goal_build_up_only_changes_the_display(self):
        self.assertFalse(DEFAULTS["show_goal_build_up"])
        for value in ("yes", "no"):
            path = _write(
                f"show_goal_build_up:\n  enabled: {value}\n"
                "detect_passes:\n  enabled: yes\npasser_name:\n  enabled: yes\n"
                "show_pass_details:\n  enabled: no\nassister_name:\n  enabled: no\n"
            )
            flags = load_features(path, log=False)
            self.assertEqual(flags["show_goal_build_up"], value == "yes")
            self.assertFalse(flags["show_pass_details"])
            config = PipelineConfig.short_clip(features=flags)
            self.assertEqual(config.output_events, ("goal", "foul", "pass"))
            self.assertTrue(config.name_pass_players)
            self.assertFalse(config.name_assister)

    def test_pass_detail_switch_is_independent_of_totals_and_detection(self):
        for count in ("yes", "no"):
            for details in ("yes", "no"):
                path = _write(
                    f"show_pass_count:\n  enabled: {count}\n"
                    f"show_pass_details:\n  enabled: {details}\n"
                    "detect_passes:\n  enabled: yes\npasser_name:\n  enabled: yes\n"
                )
                flags = load_features(path, log=False)
                self.assertEqual(flags["show_pass_count"], count == "yes")
                self.assertEqual(flags["show_pass_details"], details == "yes")
                config = PipelineConfig.short_clip(features=flags)
                self.assertTrue(config.name_pass_players)
                self.assertEqual(config.output_events, ("goal", "foul", "pass"))

    def test_pass_totals_only_change_the_summary(self):
        self.assertFalse(DEFAULTS["show_pass_count"])
        for value in ("yes", "no"):
            path = _write(
                f"show_pass_count:\n  enabled: {value}\n"
                "detect_passes:\n  enabled: yes\npasser_name:\n  enabled: yes\n"
                "assister_name:\n  enabled: no\n"
            )
            flags = load_features(path, log=False)
            self.assertEqual(flags["show_pass_count"], value == "yes")
            config = PipelineConfig.short_clip(features=flags)
            self.assertIn("pass", config.output_events)
            self.assertTrue(config.name_pass_players)
            self.assertFalse(config.name_assister)

    def test_passer_name_needs_passes(self):
        config = PipelineConfig.short_clip(features=dict(DEFAULTS, passer_name=True, detect_passes=False))
        self.assertFalse(config.name_pass_players)
        self.assertNotIn("pass", config.output_events)


def _goal():
    scorer = {"role": "scorer", "track_id": 4, "team_name": "Real Madrid", "jersey_number": 7,
              "player_name": "Vinicius Junior", "jersey_confidence": 0.9}
    assister = {"role": "assister", "track_id": 5, "team_name": "Real Madrid", "jersey_number": 10,
                "player_name": "Kylian Mbappe"}
    return {"event": "goal", "team_name": "Real Madrid", "scorer": dict(scorer), "actors": [scorer, assister]}


def _pass():
    return {"event": "pass", "team_name": "Real Madrid", "actors": [
        {"role": "passer", "track_id": 4, "jersey_number": 8, "player_name": "Luka Modric"},
        {"role": "receiver", "track_id": 5, "jersey_number": 10, "player_name": "Kylian Mbappe"},
    ]}


class NameSwitchTests(unittest.TestCase):
    def test_everything_on_keeps_names(self):
        events = [_goal(), _pass()]
        apply_name_switches(events, PipelineConfig.short_clip(features=dict(DEFAULTS, detect_passes=True, passer_name=True)))
        self.assertEqual(events[0]["scorer"]["player_name"], "Vinicius Junior")
        self.assertEqual(len(events[0]["actors"]), 2)
        self.assertIn("Modric", describe_event(events[1]))
        self.assertIn("Mbappe", describe_event(events[1]))

    def test_scorer_and_assister_switches(self):
        events = [_goal()]
        apply_name_switches(events, PipelineConfig.short_clip(
            features=dict(DEFAULTS, goal_scorer_name=False, assister_name=False)))
        goal = events[0]
        self.assertIsNone(goal["scorer"]["player_name"])
        self.assertIsNone(goal["scorer"]["jersey_number"])
        self.assertEqual(goal["scorer"]["team_name"], "Real Madrid")
        self.assertEqual([actor["role"] for actor in goal["actors"]], ["scorer"])

    def test_passer_name_off_keeps_the_pass_without_players(self):
        events = [_pass()]
        apply_name_switches(events, PipelineConfig.short_clip(features=dict(DEFAULTS, detect_passes=True)))
        self.assertTrue(all(actor["player_name"] is None for actor in events[0]["actors"]))
        self.assertEqual(describe_event(events[0]), "PASS — Real Madrid")


if __name__ == "__main__":
    unittest.main()
