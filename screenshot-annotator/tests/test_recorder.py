"""Step recorder: the user works on the live page, every meaningful click becomes a guide step."""
import unittest

from helpers import BrowserCase, engine_paths

STEPS = """() => { const s = Palikkashot.ui.current; return (s.guide ? s.guide.steps : []).map((st) => ({
  draft: st.draft, text: s.stepInstruction(st), url: st.url, ms: st.snapshotMs, frame: st.state.frame, ops: st.state.ops,
  marker: st.state.annotations.find((a) => a.id === st.markerId), target: st.target })); }"""
SPY = """() => { window.__snaps = 0; const o = Palikkashot.snapshot.snapshot;
  Palikkashot.snapshot.snapshot = (...a) => { window.__snaps++; return o(...a); }; }"""


class RecorderCase(BrowserCase):
    with_ui = True
    fixture = "wizard.html"

    def setUp(self):
        super().setUp()
        self.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=self.base)
        self.load(self.fixture)
        self.warnings = []
        self.page.on("console", lambda m: self.warnings.append(m.text) if m.type == "warning" else None)

    def open_stage(self):
        self.js("() => Palikkashot.ui.open({ photo: null, restore: false })")
        self.page.wait_for_selector("#palikkashot-host")

    def record(self, **opts):
        self.open_stage()
        if opts:
            self.js("(o) => Palikkashot.ui.current.startRecording(o)", opts)
        else:
            self.page.click("[data-action=record]")
        self.page.wait_for_selector(".ps-pill [data-rec=stop]")

    def steps(self):
        return self.js(STEPS)

    def wait_steps(self, n):
        self.page.wait_for_function(f"() => Palikkashot.ui.current.guide && Palikkashot.ui.current.guide.steps.length === {n}")

    def texts(self):
        return [s["text"] for s in self.steps()]

    def goto_step(self, n):
        """Move the wizard forward without recording."""
        if n >= 2:
            self.js("() => document.getElementById('next1').click()")
        if n >= 3:
            self.js("() => document.getElementById('next2').click()")
        self.js("() => { window.__clicks = {}; window.__prevented = []; }")


class RecorderTest(RecorderCase):
    def test_click_records_pre_click_state_and_page_handles_it_once(self):
        self.record()
        self.page.click("#next1")
        self.wait_steps(1)
        st = self.steps()[0]
        self.assertEqual(st["text"], "Click **Next**")
        self.assertTrue(st["url"].endswith("?step=1"), st["url"])
        self.assertTrue(self.page.url.endswith("?step=2"))
        self.assertTrue(self.js("() => !document.getElementById('step2').hidden"), "the page handled the click")
        scene_text = self.js("() => Palikkashot.ui.current.guide.steps[0].scene.el.textContent")
        self.assertIn("Step 1 of 3", scene_text)
        self.assertNotIn("Step 2 of 3", scene_text)
        self.assertEqual(self.js("() => window.__clicks.next1"), 1)
        self.assertEqual(set(self.js("() => window.__prevented")), {False})
        self.assertEqual(st["marker"]["anchor"]["target"]["id"], "next1")
        self.assertEqual(st["marker"]["label"], "Click **Next**")
        self.assertEqual(self.errors, [])

    def test_typing_is_one_step_per_field_and_shares_the_next_snapshot(self):
        self.record()
        self.page.click("#email")
        self.page.keyboard.type("asko@example.org")
        self.page.click("#next1")
        self.wait_steps(2)
        self.assertEqual(self.texts(), ["Type in **Email**", "Click **Next**"])
        r = self.js("""() => { const [a, b] = Palikkashot.ui.current.guide.steps;
          const id = a.scene.liveMap.get(document.getElementById('email'));
          const shown = Palikkashot.recipe.derive(a.scene, a.state).querySelector(`[data-ps-id="${id}"]`).getAttribute('value');
          const has = (st) => st.state.ops.some((o) => o.op === 'anonymize' && o.id === id);
          return { shared: a.scene === b.scene, opsA: has(a), opsB: has(b), shown,
                   json: JSON.stringify([a.action, a.draft, b.action, b.draft, a.target, b.target]) }; }""")
        self.assertTrue(r["shared"], "the field step reuses the snapshot taken for the next click")
        self.assertTrue(r["opsA"] and r["opsB"], "typed values are anonymized in the screenshots")
        self.assertNotEqual(r["shown"], "asko@example.org")
        self.assertNotIn("asko", r["json"])

    def test_field_change_after_a_committed_click_takes_its_own_snapshot(self):
        # Regression: a change right after a click step (within the reuse window) reused that click's
        # pre-click snapshot, so the field step showed the page before the click (the docs guide showed
        # the event list for "Type in Full name"). Only a press still pending may share its snapshot.
        self.goto_step(2)
        self.record()
        self.js("""() => { const b = document.getElementById('open-settings');
          b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, button: 0, isPrimary: true }));
          b.click();
          const t = document.getElementById('theme');
          t.value = 'Dark';
          t.dispatchEvent(new Event('change', { bubbles: true })); }""")
        self.wait_steps(2)
        r = self.js("""() => { const [a, b] = Palikkashot.ui.current.guide.steps;
          const theme = document.getElementById('theme');
          return { shared: a.scene === b.scene, before: a.scene.liveMap.has(theme), after: b.scene.liveMap.has(theme) }; }""")
        self.assertFalse(r["before"], "the click step shows the page before the dialog opened")
        self.assertFalse(r["shared"])
        self.assertTrue(r["after"], "the field step shows the open dialog with its field")

    def test_password_is_never_recorded(self):
        self.record()
        self.page.click("#password")
        self.page.keyboard.type("hunter2-SECRET")
        self.page.click("#next1")
        self.wait_steps(2)
        self.assertEqual(self.texts(), ["Enter your password in **Password**", "Click **Next**"])
        blob = self.js("""() => { const s = Palikkashot.ui.current;
          return JSON.stringify(s.guide.steps.map((st) => ({ ...st, scene: st.scene.el.outerHTML, stack: null }))) + s.guideMarkdown(); }""")
        self.assertNotIn("hunter2", blob)
        self.assertNotIn("SECRET", blob)

    def test_checkbox_via_label_text_is_one_step_with_pre_click_image(self):
        self.goto_step(2)
        self.record()
        self.page.click("label:has(#subscribe)", position={"x": 60, "y": 10})
        self.wait_steps(1)
        self.page.wait_for_timeout(450)
        st = self.steps()
        self.assertEqual(len(st), 1)
        self.assertEqual(st[0]["text"], "Check **Subscribe**")
        self.assertEqual(st[0]["target"]["id"], "subscribe")
        r = self.js("""() => { const st = Palikkashot.ui.current.guide.steps[0];
          const id = st.scene.liveMap.get(document.getElementById('subscribe'));
          return [st.scene.find(id).hasAttribute('checked'), document.getElementById('subscribe').checked, window.__clicks.subscribe]; }""")
        self.assertEqual(r, [False, True, 1])

    def test_select_radio_and_link(self):
        self.record()
        self.page.select_option("#country", "FI")
        self.page.click("#next1")
        self.page.click("#monthly")
        self.page.click("#terms")
        self.wait_steps(4)
        self.assertEqual(self.texts(), ["Select **Finland** in **Country**", "Click **Next**", "Select **Monthly**", "Open **Terms**"])
        self.assertTrue(self.page.url.endswith("#terms"))

    def test_auto_frame_uses_card_and_dialog(self):
        self.goto_step(2)
        self.record()
        card = self.js("() => { const r = document.getElementById('step2').getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; }")
        self.page.click("#open-settings")
        dialog = self.js("() => { const r = document.getElementById('dialog').getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; }")
        self.page.click("#save")
        self.wait_steps(2)
        st = self.steps()

        def padded(r):
            x, y = round(r["x"] - 16), round(r["y"] - 16)
            return {"x": x, "y": y, "w": round(r["x"] + r["w"] + 16) - x, "h": round(r["y"] + r["h"] + 16) - y}

        self.assertEqual(st[0]["frame"], padded(card))
        self.assertEqual(st[1]["frame"], padded(dialog))
        for s in st:
            m, f = s["marker"], s["frame"]
            self.assertTrue(f["x"] <= m["cx"] <= f["x"] + f["w"] and f["y"] <= m["cy"] <= f["y"] + f["h"])

    def test_viewport_frame_mode(self):
        self.record()
        self.page.click(".ps-pill [data-rec=frame]")
        self.page.click("#next1")
        self.wait_steps(1)
        self.assertEqual(self.steps()[0]["frame"], {"x": 0, "y": 0, "w": 1000, "h": 700})

    def test_page_keeps_working_and_only_meaningful_clicks_snapshot(self):
        self.record()
        self.js(SPY)
        self.page.click("#email")
        self.page.keyboard.type("hello")
        self.assertEqual(self.js("() => window.__pageKeys"), 5, "keys reach the page while recording")
        self.assertEqual(self.js("() => document.getElementById('email').value"), "hello")
        self.page.click("#blank")
        self.page.mouse.click(900, 650)
        self.page.click("#next1", button="right")
        self.page.click("#next1", button="middle")
        self.page.click(".ps-pill [data-rec=anon]")
        self.page.click(".ps-pill [data-rec=anon]")
        # The email change fired on the blank click: one fresh snapshot, nothing else.
        self.wait_steps(1)
        self.assertEqual(self.texts(), ["Type in **Email**"])
        self.assertEqual(self.js("() => window.__snaps"), 1)
        self.assertTrue(self.js("() => document.getElementById('step2').hidden"), "no click reached Next")
        self.assertEqual(self.js("() => document.querySelectorAll('palikkashot-defaults, palikkashot-offscreen').length"), 0)

    def test_double_click_is_one_step(self):
        self.goto_step(2)
        self.record()
        self.page.dblclick("#open-settings")
        self.wait_steps(1)
        self.page.wait_for_timeout(450)
        self.assertEqual(self.texts(), ["Click **Open settings**"])

    def test_limit_stops_snapshots(self):
        self.record(maxSteps=2)
        self.page.click("#next1")
        self.page.click("#monthly")
        self.wait_steps(2)
        self.js(SPY)
        self.page.click("#yearly")
        self.page.wait_for_timeout(100)
        self.assertEqual(len(self.steps()), 2)
        self.assertEqual(self.js("() => window.__snaps"), 0)
        self.assertIn("Limit", self.page.inner_text(".ps-pill"))
        self.assertTrue(self.js("() => document.getElementById('yearly').checked"))

    def test_recorder_never_throws_into_the_page(self):
        self.record()
        self.js("() => { Palikkashot.snapshot.snapshot = () => { throw new Error('boom'); }; }")
        self.page.click("#next1")
        self.page.click("#monthly")
        self.assertEqual(self.js("() => [window.__clicks.next1, document.getElementById('monthly').checked]"), [1, True])
        self.assertEqual(len([w for w in self.warnings if "[Palikkashot]" in w]), 1, "logged once")
        self.assertEqual(self.errors, [])

    def test_flash_after_step_and_one_slow_warning(self):
        self.record()
        self.js("""() => { const s = Palikkashot.ui.current; window.__toasts = [];
          const t = s.toast.bind(s); s.toast = (m, ...a) => { window.__toasts.push(m); return t(m, ...a); };
          const o = Palikkashot.snapshot.snapshot;
          Palikkashot.snapshot.snapshot = (...a) => { const t0 = performance.now(); while (performance.now() - t0 < 1600); return o(...a); }; }""")
        self.page.click("#next1")
        self.page.wait_for_selector(".ps-pill:has-text('Step 1 recorded')")
        self.page.click("#monthly")
        self.wait_steps(2)
        self.assertGreaterEqual(self.steps()[0]["ms"], 1600)
        slow = [t for t in self.js("() => window.__toasts") if "slow" in t]
        self.assertEqual(len(slow), 1)
        self.assertIn("Viewport", slow[0])

    def test_toggle_while_recording_stops_and_opens_the_guide(self):
        self.record()
        self.page.click("#next1")
        self.wait_steps(1)
        self.js("() => Palikkashot.ui.toggle()")
        self.assertTrue(self.js("() => !!document.getElementById('palikkashot-host')"))
        self.assertIsNone(self.js("() => Palikkashot.ui.current.recorder"))
        self.page.wait_for_selector(".ps-guide:not([hidden]) .ps-guide-row")
        self.assertEqual(self.js("() => localStorage.getItem('palikkashot:guide:interrupted')"), "null")

    def test_discard_drops_the_recording(self):
        self.record()
        self.page.click("#next1")
        self.wait_steps(1)
        self.page.click(".ps-pill [data-rec=discard]")
        self.page.click(".ps-toast [data-toast='0']")
        self.assertIsNone(self.js("() => Palikkashot.ui.current.guide"))
        self.assertTrue(self.js("() => Palikkashot.ui.current.recorder === null"))
        self.page.wait_for_selector(".ps-dock:not(.ps-hidden)")

    def test_full_navigation_ends_with_a_notice(self):
        self.goto_step(3)
        self.record()
        self.page.click("#finish")
        with self.page.expect_navigation():
            self.page.click("#full")
        self.page.wait_for_load_state("load")
        for p in engine_paths(True):
            self.page.add_script_tag(path=str(p))
        self.open_stage()
        self.page.wait_for_selector(".ps-toast:not([hidden])")
        text = self.page.inner_text(".ps-toast")
        self.assertIn("ended when the page navigated", text)
        self.assertIn("2 steps", text)
        self.assertEqual(self.js("() => localStorage.getItem('palikkashot:guide:interrupted')"), "null")


class RecorderLivePageTest(RecorderCase):
    fixture = "app.html"

    def test_live_page_untouched(self):
        before = self.page_fingerprint()
        self.record()
        self.page.click("#fab")
        self.wait_steps(1)
        self.assertEqual(before, self.page_fingerprint())
        self.assertEqual(self.js("() => document.querySelectorAll('palikkashot-defaults').length"), 0)
        self.page.click(".ps-pill [data-rec=stop]")
        self.page.wait_for_selector(".ps-guide:not([hidden])")
        self.assertEqual(before, self.page_fingerprint())
        self.page.keyboard.press("Escape")  # close the panel
        self.page.keyboard.press("Escape")  # close the stage: asks first, a guide is open
        self.page.click(".ps-toast [data-toast='0']")
        self.page.wait_for_selector("#palikkashot-host", state="detached")
        self.assertEqual(before, self.page_fingerprint())
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
