"""The check of signed sentences (app/static/js/sign_check.js), run with Node and a pretend clock and camera."""

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

JS = Path(__file__).parent.parent / "app" / "static" / "js"

RUN = """
let t = 100000;
globalThis.performance = { now: () => t };
const { SignCheck, Movement } = await import(%s);
const movement = new Movement();
const said = [];
const check = new SignCheck({
  lateMs: 10000, movement,
  onSeen: (seen) => said.push(seen ? "green" : "grey"),
  onText: (text) => said.push(`now:${text}`),
  onMessage: (text, { unsure }) => said.push(`${unsure && text ? "ask" : "say"}:${text}`),
  onLongSign: () => said.push("long"),
});
let looking = true;
const wait = (ms, moved) => { for (const end = t + ms; t < end; ) { t += 125; if (looking) { movement.looks.push({ at: t, moved, share: 0 }); movement.onLook(); } } };
const still = (ms) => wait(ms, false), moving = (ms) => wait(ms, true);
const signing = () => check.activity("signing"), idle = () => check.activity("idle");
const delta = (id, text = "Hi") => check.delta(text, { item_id: id });
const good = { confidence: 0.65, segments: [{ start: 0, end: 1.5 }] };
const done = (id, text = "Hello.", more = good) => check.done(text, { item_id: id, ...more });
still(5000);
%s
process.stdout.write(JSON.stringify(said));
"""


def run(steps):
    if not shutil.which("node"):
        pytest.skip("Node is not installed")
    code = RUN % (json.dumps((JS / "sign_check.js").as_uri()), steps)
    result = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_real_signing_works_as_before():
    said = run('moving(500); signing(); moving(1000); delta("a"); moving(500); idle(); still(1500); done("a");')
    assert said == ["green", "now:Hi", "now:", "grey", "say:Hello."]


def test_nothing_is_shown_or_said_when_nothing_moved():
    assert run('signing(); still(1000); delta("a"); still(3000); idle(); still(1000); done("a");') == ["say:"]


def test_a_blink_or_a_jump_of_the_picture_is_not_signing():
    assert run('signing(); still(500); moving(250); still(1000); delta("a"); idle(); done("a");') == ["say:"]
    assert run('signing(); for (let i = 0; i < 20; i++) { still(1000); moving(125); } delta("a"); idle(); done("a");') == ["say:"]


def test_the_movement_of_the_last_sentence_does_not_count_for_the_next():
    said = run('moving(500); signing(); moving(1500); delta("a"); idle(); done("a"); still(250); signing(); still(2000); delta("b"); idle(); done("b", "False.");')
    assert "say:Hello." in said and not any("False" in s for s in said)


@pytest.mark.parametrize("weak", ["{ confidence: 0.2 }", "{ confidence: 0.9, segments: [{ start: 1, end: 1.2 }] }"])
def test_a_weak_result_is_asked_about(weak):
    assert run(f'moving(500); signing(); moving(1000); idle(); done("a", "Hello.", {weak});')[-1] == "ask:Hello."


def test_a_sentence_too_short_to_look_at_is_asked_about_and_not_lost():
    said = run('moving(500); signing(); moving(1000); idle(); done("a"); signing(); still(250); idle(); done("b", "Second.");')
    assert said[-1] == "ask:Second."


def test_a_result_without_a_score_is_not_weak():
    assert run('moving(500); signing(); moving(1000); idle(); done("a", "Hello.", { confidence: null, segments: [] });')[-1] == "say:Hello."


def test_sign_now_is_never_checked():
    said = run('check.setManual(true); signing(); still(2000); delta("a"); still(500); check.setManual(false); idle(); still(4000); done("a", "Yes.", { confidence: 0.01 });')
    assert said[0] == "green" and "now:Hi" in said and said[-1] == "say:Yes."
    # but only that one sentence
    assert run('check.setManual(true); signing(); check.setManual(false); idle(); done("a"); still(500); signing(); still(2000); delta("b"); idle(); done("b", "False.");').count("say:") == 1


def test_signing_now_goes_away_without_a_final_text_and_does_not_come_back():
    said = run('moving(500); signing(); moving(1000); delta("a"); idle(); delta("a", "Hi there"); still(15000);')
    assert said.count("now:") == 1 and "now:Hi there" not in said and "grey" in said
    # the next sentence is a new one
    assert run('moving(500); signing(); moving(1000); idle(); still(12000); moving(500); signing(); moving(1000); delta("b"); idle(); done("b");')[-1] == "say:Hello."


def test_a_sentence_right_after_another_is_shown():
    # The final text comes before Sign-Speak says that the user stopped
    said = run('moving(500); signing(); moving(1000); delta("a"); done("a"); still(250); idle(); still(500); moving(500); signing(); moving(1000); delta("b", "Second"); idle(); done("b", "Second.");')
    assert "now:Second" in said and said[-1] == "say:Second."


def test_a_sentence_counts_when_the_app_could_not_look():
    # For example in Meeting Bridge, while the user looks at the tab with the meeting
    assert run('looking = false; wait(5000); signing(); wait(2000); delta("a"); idle(); wait(1000); done("a");')[-1] == "say:Hello."


def test_only_long_real_signing_keeps_the_conversation_alive():
    assert "long" not in run('signing(); still(1000); for (let i = 0; i < 60; i++) { still(500); delta("a"); }')
    assert "long" not in run('moving(500); signing(); moving(3000); delta("a"); idle(); done("a");')
    assert "long" in run('moving(500); signing(); for (let i = 0; i < 60; i++) { moving(500); delta("a"); }')


def test_movement_can_only_block_and_never_start_signing():
    code = (JS / "sign_check.js").read_text(encoding="utf-8")
    assert not re.search(r"slr\.|sendEvent|startManualSlr|fetch\(|localStorage", code)
    assert run("moving(20000);") == []


def test_signs_do_not_restart_the_idle_timer_unchecked():
    code = (JS / "webrtc.js").read_text(encoding="utf-8")
    events = code[code.index('case "sign_activity_detection.activity"') : code.index('case "asr.transcript.delta"')]
    assert "touchActivity" not in events
