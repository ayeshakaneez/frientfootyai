import json
import unittest
from unittest.mock import patch

import httpx
from fastapi import HTTPException

from backend import written_summary as summary


class WrittenSummaryTests(unittest.TestCase):
    def test_team_selection_precedes_highlight_limit_and_omits_match_score(self):
        match = {
            "teams": [{"teamName": "Blue"}, {"teamName": "Red"}],
            "events": [{"eventType": "goal", "teamName": "Blue"} for _ in range(5)] + [
                {"eventType": "goal", "teamName": "Red", "playerName": "Alex"},
                {"eventType": "foul", "teamName": None},
            ],
        }
        first = summary.for_team(match, " red ")
        second = summary.for_team({"events": [{"eventType": "foul", "teamName": "Red"}]}, "Red")
        single = summary.clip_facts(first)
        self.assertEqual(single["event_counts"], {"goal": 1})
        self.assertEqual(single["incidents"][0]["scorer"], "Alex")
        self.assertNotIn("clip_score", single)
        combined = summary.batch_facts([first, second])
        self.assertEqual(combined["event_counts"], {"goal": 1, "foul": 1})
        self.assertNotIn("clip_score", combined)
        self.assertEqual([item["team"] for item in combined["incidents"]], ["Red", "Red"])
        self.assertEqual(len(match["events"]), 7)
        with patch("httpx.Client.post") as post:
            self.assertEqual(summary.generate_summary(summary.for_team(match, "Green")),
                             "No events were recorded for this footage.")
            post.assert_not_called()

    def test_combined_summary_preserves_chunk_order_and_ignores_kit_order(self):
        teams = [{"teamName": "Blue"}, {"teamName": "Red"}]
        matches = [
            {"teams": teams, "events": [
                {"eventType": "goal", "timeSec": 35, "teamName": "Blue"},
                {"eventType": "foul", "timeSec": 11, "teamName": "Red"},
            ]},
            {"teams": teams[::-1], "events": [
                {"eventType": "foul", "timeSec": 4, "teamName": "Blue",
                 "identityUnconfirmed": True, "playerName": "Guess"},
                {"eventType": "goal", "timeSec": 25, "teamName": "Red"},
            ]},
        ]
        lines = ["Red commit a foul.", "Blue score.", "Blue commit a foul.", "Red score."]
        reply = {"message": {"content": json.dumps({"lines": lines})}}
        with patch("httpx.Client.post", return_value=httpx.Response(200, json=reply)) as post:
            result = summary.generate_batch_summary(matches)
        actions = json.loads(post.call_args.kwargs["json"]["messages"][1]["content"])["incidents"]
        self.assertEqual([(e["type"], e["team"]) for e in actions],
                         [("foul", "Red"), ("goal", "Blue"), ("foul", "Blue"), ("goal", "Red")])
        self.assertIsNone(actions[2]["fouler"])
        self.assertEqual(result, " ".join(lines) + " Across these highlights, Blue and Red score once each.")

    def test_combined_totals_include_omitted_events_and_hide_unassigned_scores(self):
        teams = [{"teamName": "Blue"}, {"teamName": "Red"}]
        events = [{"eventType": "goal", "teamName": "Blue"} for _ in range(9)]
        matches = [{"teams": teams, "events": events}, {"events": [{"eventType": "foul"}]}]
        facts = summary.batch_facts(matches)
        self.assertEqual(facts["clip_score"], {"Blue": 9, "Red": 0})
        self.assertEqual(len(facts["incidents"]), 4)
        self.assertEqual(facts["incidents"][-1]["type"], "foul")
        events.append({"eventType": "goal"})
        self.assertNotIn("clip_score", summary.batch_facts(matches))
        with patch("httpx.Client.post") as post:
            self.assertEqual(summary.generate_batch_summary([{"events": []}]),
                             "No events were recorded for this footage.")
            post.assert_not_called()

    def test_payload_contains_clip_facts_only(self):
        match = {
            "teams": [{"teamName": "Blue"}, {"teamName": "Red"}],
            "play": [{"teamId": 1, "score": 5}],
            "events": [
                {"eventType": "goal", "timeSec": 20, "teamName": "Blue", "playerName": "Lee"},
                {"eventType": "foul", "timeSec": 10, "identityUnconfirmed": True,
                 "playerName": "Speculative name", "description": "unverified full-match result",
                 "clipFileLocation": "private/path.mp4"},
            ],
        }
        lines = [
            "There's a foul.",
            "Lee scores for Blue.",
        ]
        with patch("httpx.Client.post", return_value=httpx.Response(
                200, json={"message": {"content": json.dumps({"lines": lines})}})) as post:
            self.assertEqual(
                summary.generate_summary(match),
                "It's Blue against Red. There's a foul 10 seconds in. "
                "Lee scores for Blue 20 seconds in. That makes 2 events in this passage of play.",
            )
        payload = post.call_args.kwargs["json"]
        self.assertEqual(post.call_args.args[0], "http://127.0.0.1:11434/api/chat")
        self.assertEqual(payload["model"], "gemma3:4b")
        line_schema = payload["format"]["properties"]["lines"]
        self.assertEqual((line_schema["minItems"], line_schema["maxItems"]), (2, 2))
        facts = json.loads(payload["messages"][1]["content"])
        self.assertEqual(facts, {
            "incidents": [
                {"type": "foul", "team": None, "fouler": None},
                {"type": "goal", "team": "Blue", "scorer": "Lee"},
            ],
        })

    def test_one_event_gets_an_extra_timing_line_without_inventing_another_event(self):
        match = {"events": [{"eventType": "goal", "teamName": "Blue", "timeSec": 21.5}]}
        reply = {"message": {"content": json.dumps({"lines": ["Blue scores for Blue."]})}}
        with patch("httpx.Client.post", return_value=httpx.Response(200, json=reply)):
            result = summary.generate_summary(match)
        self.assertEqual(
            result,
            "Here's how the action unfolds. Blue scores. It comes 21.5 seconds into the action. "
            "That makes 1 event in this passage of play.",
        )

    def test_clip_score_uses_team_ids_and_excludes_unassigned_goals(self):
        match = {
            "teams": [{"teamId": 1, "teamName": "Blue"}, {"teamId": 2, "teamName": "Red"}],
            "play": [{"teamId": 2, "score": 1}, {"teamId": 1, "score": 0}],
            "events": [{"eventType": "goal", "teamName": "Red"}],
        }
        self.assertEqual(summary.clip_facts(match)["clip_score"], {"Blue": 0, "Red": 1})
        self.assertEqual(
            summary.recap_conclusion(summary.clip_facts(match)),
            "Red have the edge in this spell, outscoring Blue 1–0.",
        )
        match["events"].append({"eventType": "goal"})
        self.assertNotIn("clip_score", summary.clip_facts(match))

    def test_pass_counts_hide_passers_in_single_and_combined_written_summaries(self):
        match = {"events": [
            {"eventType": "pass", "playerName": "Alex"},
            {"eventType": "cross", "playerName": "Taylor"},
            {"eventType": "goal", "playerName": "Lee"},
        ]}
        for enabled in (True, False):
            flags = {"show_pass_count": enabled}
            with patch.object(summary, "load_features", return_value=flags), patch.object(summary, "_generate") as generate:
                summary.generate_summary(match)
                summary.generate_batch_summary([match])
                for call in generate.call_args_list:
                    facts = call.args[0]
                    self.assertEqual(facts["event_counts"], {"pass": 1, "cross": 1, "goal": 1})
                    types = [item["type"] for item in facts["incidents"]]
                    self.assertEqual(types, ["goal"] if enabled else ["goal", "pass", "cross"])
                    self.assertEqual(facts["incidents"][0]["scorer"], "Lee")

    def test_disabling_both_pass_displays_keeps_names_out_of_the_recap(self):
        match = {"events": [{"eventType": "pass", "playerName": "Alex"}, {"eventType": "goal"}]}
        flags = {"show_pass_count": False, "show_pass_details": False}
        with patch.object(summary, "load_features", return_value=flags), patch.object(summary, "_generate") as generate:
            summary.generate_summary(match)
            summary.generate_batch_summary([match])
            for call in generate.call_args_list:
                incidents = call.args[0]["incidents"]
                self.assertEqual([event["type"] for event in incidents], ["goal"])

    def test_pass_only_summary_needs_no_model_in_count_mode(self):
        match = {"events": [{"eventType": "pass", "playerName": "Alex"}]}
        with patch.object(summary, "load_features", return_value={"show_pass_count": True}), patch("httpx.Client.post") as post:
            self.assertEqual(summary.generate_summary(match), "Only passes were recorded.")
            self.assertEqual(summary.generate_batch_summary([match]), "Only passes were recorded.")
            post.assert_not_called()

    def test_large_lists_keep_totals_and_key_events(self):
        events = [{"eventType": "pass", "timeSec": i} for i in range(300)]
        events.append({"eventType": "goal", "timeSec": 400})
        facts = summary.clip_facts({"events": events})
        self.assertEqual(facts["event_counts"], {"pass": 300, "goal": 1})
        self.assertEqual(len(facts["incidents"]), 3)
        self.assertEqual(facts["incidents"][-1]["type"], "goal")

    def test_empty_match_does_not_invent_events(self):
        with patch("httpx.Client.post") as post:
            self.assertEqual(summary.generate_summary({"events": []}), "No events were recorded for this footage.")
            post.assert_not_called()

    def test_service_errors_allow_retry(self):
        match = {"events": [{"eventType": "goal"}]}
        for result, expected in [
            (httpx.Response(404), 503),
            (httpx.Response(500), 502),
            (httpx.Response(200, json={"message": {"content": " "}}), 502),
            (httpx.Response(200, json={"message": {"content": '{"lines":["One line.","Extra line."]}'}}), 502),
            (httpx.ConnectError("offline"), 503),
            (httpx.ReadTimeout("timed out"), 504),
        ]:
            with self.subTest(result=result), patch("httpx.Client.post", side_effect=[result]):
                with self.assertRaises(HTTPException) as caught:
                    summary.generate_summary(match)
                self.assertEqual(caught.exception.status_code, expected)
