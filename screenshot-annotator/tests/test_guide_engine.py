"""Engine side of guides and legends: instruction text, auto frame, markers, Markdown, legend rendering."""
import unittest

from helpers import BrowserCase, decode_png

VP = {"x": 0, "y": 0, "w": 1000, "h": 700}
DOC = {"w": 1000, "h": 2000}


class GuideEngineTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load("wizard.html")

    def instr(self, action):
        return self.js("(a) => Palikkashot.guide.instruction(a)", action)

    def test_instruction_table(self):
        rows = [
            ({"role": "button", "name": "Save"}, "Click **Save**"),
            ({"role": "button", "name": ""}, "Click the highlighted button"),
            ({"role": None, "name": "Card"}, "Click **Card**"),
            ({"role": None, "name": ""}, "Click the highlighted element"),
            ({"role": "link", "name": "Settings"}, "Open **Settings**"),
            ({"role": "tab", "name": "Billing"}, "Select the **Billing** tab"),
            ({"role": "menuitem", "name": "Export"}, "Choose **Export**"),
            ({"role": "option", "name": "Export"}, "Choose **Export**"),
            ({"role": "checkbox", "name": "Subscribe", "checked": True}, "Check **Subscribe**"),
            ({"role": "checkbox", "name": "Subscribe", "checked": False}, "Uncheck **Subscribe**"),
            ({"role": "switch", "name": "Dark mode", "checked": True}, "Turn on **Dark mode**"),
            ({"role": "switch", "name": "Dark mode", "checked": False}, "Turn off **Dark mode**"),
            ({"role": "radio", "name": "Monthly"}, "Select **Monthly**"),
            ({"role": "disclosure", "name": "Details", "expanded": False}, "Expand **Details**"),
            ({"role": "disclosure", "name": "Details", "expanded": True}, "Collapse **Details**"),
            ({"kind": "change", "role": "combobox", "name": "Country", "optionText": "Finland"}, "Select **Finland** in **Country**"),
            ({"kind": "change", "role": "combobox", "name": "Country"}, "Select **Country**"),
            ({"kind": "change", "role": "textbox", "name": "Email"}, "Type in **Email**"),
            ({"kind": "change", "role": "textbox", "name": ""}, "Type in the highlighted field"),
            ({"kind": "change", "role": "textbox", "name": "Password", "sensitive": True}, "Enter your password in **Password**"),
            ({"kind": "change", "role": "textbox", "name": "", "sensitive": True}, "Enter your password"),
        ]
        for action, want in rows:
            with self.subTest(action=action):
                self.assertEqual(self.instr(action), want)

    def test_instruction_names_are_cleaned_and_escaped(self):
        self.assertEqual(self.instr({"role": "button", "name": "a*b_[c]`"}), "Click **a\\*b\\_\\[c\\]\\`**")
        self.assertEqual(self.instr({"kind": "change", "role": "textbox", "name": "  Email:\n "}), "Type in **Email**")
        self.assertEqual(self.instr({"kind": "change", "role": "textbox", "name": "Name *"}), "Type in **Name**")
        long = self.instr({"role": "button", "name": "x" * 70})
        self.assertEqual(long, "Click **" + "x" * 59 + "…**")
        # Typed values never appear, even if a caller passes one.
        self.assertEqual(self.instr({"kind": "change", "role": "textbox", "name": "Email", "value": "a@b.c"}), "Type in **Email**")

    def test_action_for_reads_roles_and_control_names(self):
        r = self.js("""() => {
          const G = Palikkashot.guide, q = (s) => document.querySelector(s);
          document.getElementById('country').value = 'FI';
          return {
            country: G.actionFor(q('#country'), 'change'),
            email: G.actionFor(q('#email'), 'change'),
            next: G.actionFor(q('#next1'), 'click'),
            terms: G.actionFor(q('#terms'), 'click'),
            subscribe: G.actionFor(q('#subscribe'), 'click'),
          }; }""")
        self.assertEqual((r["country"]["role"], r["country"]["name"], r["country"]["optionText"]), ("combobox", "Country", "Finland"))
        self.assertEqual((r["email"]["role"], r["email"]["name"]), ("textbox", "Email"))
        self.assertEqual((r["next"]["role"], r["next"]["name"]), ("button", "Next"))
        self.assertEqual((r["terms"]["role"], r["terms"]["name"]), ("link", "Terms"))
        self.assertEqual((r["subscribe"]["role"], r["subscribe"]["name"]), ("checkbox", "Subscribe"))
        self.assertFalse(r["email"]["sensitive"])

    def test_action_for_never_reads_field_values(self):
        r = self.js("""() => {
          const reads = { n: 0 };
          const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          for (const id of ['password', 'email']) {
            const el = document.getElementById(id);
            d.set.call(el, id === 'password' ? 'hunter2-SECRET' : 'asko@example.org');
            Object.defineProperty(el, 'value', { configurable: true,
              get() { reads.n++; return d.get.call(this); }, set(v) { d.set.call(this, v); } });
          }
          const pw = Palikkashot.guide.actionFor(document.getElementById('password'), 'change');
          const em = Palikkashot.guide.actionFor(document.getElementById('email'), 'change');
          return { reads: reads.n, pw, em, json: JSON.stringify([pw, em]) }; }""")
        self.assertEqual(r["reads"], 0)
        self.assertTrue(r["pw"]["sensitive"])
        self.assertNotIn("SECRET", r["json"])
        self.assertNotIn("asko", r["json"])
        self.assertEqual(self.instr(r["pw"]), "Enter your password in **Password**")

    def test_meaningful_target(self):
        r = self.js("""() => {
          const G = Palikkashot.guide, q = (s) => document.querySelector(s);
          const label = q('#subscribe').closest('label');
          const span = document.createElement('span'); span.textContent = 'Next';
          const btn = q('#next2'); btn.textContent = ''; btn.appendChild(span);
          const id = (el) => el ? el.id || el.tagName : null;
          return [id(G.meaningfulTarget(label)), id(G.meaningfulTarget(span)), id(G.meaningfulTarget(q('#blank'))),
                  id(G.meaningfulTarget(q('#terms'))), id(G.meaningfulTarget(document.body))]; }""")
        self.assertEqual(r, ["subscribe", "next2", None, "terms", None])

    def frame(self, target, candidates, **opts):
        return self.js("([t, c, vp, doc, o]) => Palikkashot.guide.autoFrame(t, c, vp, doc, o)", [target, candidates, VP, DOC, opts])

    def test_auto_frame(self):
        target = {"x": 320, "y": 250, "w": 60, "h": 30}
        dialog = {"kind": "dialog", "rect": {"x": 300, "y": 120, "w": 320, "h": 200}}
        outer = {"kind": "container", "rect": {"x": 100, "y": 100, "w": 600, "h": 400}}
        self.assertEqual(self.frame(target, [outer, dialog]), {"x": 284, "y": 104, "w": 352, "h": 232}, "dialog wins")
        tiny = {"kind": "container", "rect": {"x": 310, "y": 240, "w": 100, "h": 50}}
        self.assertEqual(self.frame(target, [tiny, outer]), {"x": 84, "y": 84, "w": 632, "h": 432}, "too small: next ancestor")
        huge = {"kind": "container", "rect": {"x": 0, "y": 0, "w": 1000, "h": 650}}
        self.assertEqual(self.frame(target, [huge]), VP, "covers >85% of the viewport")
        self.assertEqual(self.frame(target, []), VP)
        self.assertEqual(self.frame(target, [outer], mode="viewport"), VP)
        self.assertEqual(self.frame(target, [outer], fixed=True), VP)
        self.assertEqual(self.frame(target, [dialog, outer], fixed=True)["w"], 352, "a fixed dialog still frames")
        edge = {"kind": "container", "rect": {"x": 5, "y": 300, "w": 400, "h": 200}}
        self.assertEqual(self.frame({"x": 20, "y": 320, "w": 50, "h": 20}, [edge])["x"], 0, "clamped to the document")
        scrolled = self.js("([t, c, doc]) => Palikkashot.guide.autoFrame(t, c, { x: 0, y: 900, w: 1000, h: 700 }, doc, {})",
                           [target, [], DOC])
        self.assertEqual(scrolled, {"x": 0, "y": 900, "w": 1000, "h": 700})

    def test_marker_for(self):
        r = self.js("""() => {
          const G = Palikkashot.guide, A = Palikkashot.annotations;
          const frame = { x: 300, y: 250, w: 400, h: 200 };
          const left = G.markerFor({ x: 400, y: 300, w: 80, h: 30 }, frame, 3, { color: '#FAC80A' });
          const corner = G.markerFor({ x: 310, y: 300, w: 80, h: 30 }, frame, 4, {});
          const inside = (a) => { const b = A.bbox(a); return b.x >= frame.x && b.y >= frame.y && b.x + b.w <= frame.x + frame.w && b.y + b.h <= frame.y + frame.h; };
          return { left, corner, insideLeft: inside(left), insideCorner: inside(corner), bw: 28 * A.BRICK_W_RATIO }; }""")
        left = r["left"]
        self.assertEqual((left["type"], left["number"], left["r"], left["color"]), ("callout", 3, 28, "#FAC80A"))
        self.assertAlmostEqual(left["cx"], 400 - 6 - r["bw"] / 2, places=3)
        self.assertEqual(left["cy"], 315)
        self.assertLess(r["corner"]["cx"], 330, "falls back to the target's corner")
        self.assertTrue(r["insideLeft"] and r["insideCorner"])

    def test_numbered_marker_and_letter_suffixes(self):
        r = self.js("""() => {
          const list = [{ id: 'e1', type: 'callout', number: 1 }, { id: 'm', type: 'callout', number: 9 },
                        { id: 'r', type: 'rect' }, { id: 'e2', type: 'callout', number: '7b' }];
          const out = Palikkashot.guide.numbered(list, 'm', 3);
          return { out: out.map((a) => a.number === undefined ? null : a.number), stored: list.map((a) => a.number ?? null) }; }""")
        self.assertEqual(r["out"], ["3a", 3, None, "3b"])
        self.assertEqual(r["stored"], [1, 9, None, "7b"], "inputs untouched")

    def test_file_names_and_markdown(self):
        r = self.js("""() => {
          const G = Palikkashot.guide;
          return { a: G.fileName(1, 3), b: G.fileName(7, 120), c: G.fileName(12, 12),
                   alt: G.altText('Click **a\\\\[b\\\\]** `x`'),
                   md: G.markdown({ title: 'Sign up', steps: [
                     { instruction: 'Type in **Email**', image: 'step-01.png', legend: [] },
                     { instruction: 'Click **Next**', image: 'step-02.png', legend: [{ number: '2a', label: 'The progress bar' }] },
                     { instruction: 'Select **Finland** in **Country**', image: 'step-03.png', legend: [] } ] }) }; }""")
        self.assertEqual((r["a"], r["b"], r["c"]), ("step-01.png", "step-007.png", "step-12.png"))
        self.assertEqual(r["alt"], "Click a\\[b\\] x")
        self.assertEqual(r["md"], (
            "# Sign up\n\n"
            "1. Type in **Email**\n\n   ![Type in Email](step-01.png)\n\n"
            "2. Click **Next**\n\n   ![Click Next](step-02.png)\n\n   - **2a** The progress bar\n\n"
            "3. Select **Finland** in **Country**\n\n   ![Select Finland in Country](step-03.png)\n"))


class LegendEngineTest(BrowserCase):
    def setUp(self):
        super().setUp()
        self.load()

    def test_items_and_markdown(self):
        r = self.js("""() => {
          const L = Palikkashot.legend;
          const c = (number, label) => ({ id: String(number), type: 'callout', cx: 0, cy: 0, r: 20, color: '#F2705E', number, label });
          const items = L.items([c(2, 'Second'), c(1, ' First\\nline '), c(3), c(4, '   '), { type: 'rect', label: 'x' }]);
          return {
            items: items.map((i) => [i.number, i.label]),
            md: L.markdown(items),
            gap: L.markdown(L.items([c(1, 'a'), c(3, 'c')])),
            letters: L.markdown(L.items([c('3a', 'y'), c(3, 'x')])),
            natural: L.items([c(10, 'ten'), c('2a', 'two a'), c(2, 'two')]).map((i) => i.number),
            empty: L.markdown([]),
            plain: L.plain('Click **Save** \\\\*now\\\\* `x`'),
          }; }""")
        self.assertEqual(r["items"], [[1, "First line"], [2, "Second"]])
        self.assertEqual(r["md"], "1. First line\n2. Second\n")
        self.assertEqual(r["gap"], "- **1** a\n- **3** c\n", "an ordered list would renumber 3 as 2")
        self.assertEqual(r["letters"], "- **3** x\n- **3a** y\n")
        self.assertEqual(r["natural"], [2, "2a", 10])
        self.assertEqual(r["empty"], "")
        self.assertEqual(r["plain"], "Click Save *now* x")

    def test_sanitize_keeps_label_and_short_string_numbers(self):
        r = self.js("""() => {
          const s = (o) => Palikkashot.annotations.sanitize({ type: 'callout', cx: 1, cy: 2, r: 20, ...o });
          return [s({ label: 'Hello' }).label, s({ label: 7 }).label ?? null, s({ label: 'x'.repeat(600) }).label.length,
                  s({ number: '3a' }).number, s({ number: '12' }).number, s({ number: '<b>x' }).number, s({ number: 'abcde' }).number,
                  s({ number: 2 }).number]; }""")
        self.assertEqual(r, ["Hello", None, 500, "3a", 12, 1, 1, 2])

    def test_layout_grows_with_items(self):
        r = self.js("""() => {
          const L = Palikkashot.legend;
          const it = (n) => Array.from({ length: n }, (_, i) => ({ number: i + 1, label: 'Label ' + i, color: '#F2705E' }));
          return [L.layout([], 400).height, L.layout(it(1), 400).height, L.layout(it(3), 400).height,
                  L.layout([{ number: 1, label: 'word '.repeat(60), color: '#F2705E' }], 400).height]; }""")
        self.assertEqual(r[0], 0)
        self.assertGreater(r[1], 0)
        self.assertGreater(r[2], r[1])
        self.assertGreater(r[3], r[1], "long labels wrap")

    def test_recipe_round_trip_and_run_with_legend(self):
        r = self.js("""async () => {
          const PS = Palikkashot;
          const scene = PS.snapshot.snapshot();
          PS.snapshot.mountOffscreen(scene)();
          const st = PS.recipe.emptyState();
          st.frame = { x: 0, y: 0, w: 400, h: 300 };
          st.legend = true;
          st.annotations.push({ id: 'c', type: 'callout', cx: 100, cy: 100, r: 28, color: '#F2705E', number: 1, label: 'Open the menu' });
          const recipe = JSON.parse(JSON.stringify(PS.recipe.fromState(scene, st)));
          const back = PS.recipe.toState(scene, recipe).state;
          const out = await PS.recipe.run(recipe);
          const plain = await PS.recipe.run({ ...recipe, legend: false });
          const band = PS.legend.layout(PS.legend.items(st.annotations), 400).height;
          const svg = (await PS.recipe.run(recipe, { format: 'svg' })).svg;
          return { legend: recipe.legend, back: back.legend, label: back.annotations[0].label, h: out.height, plainH: plain.height, band,
                   png: out.dataUrl, svgHasLabel: svg.includes('Open the menu'), svgViewBox: /viewBox="([^"]+)"/.exec(svg)[1] }; }""")
        self.assertTrue(r["legend"] and r["back"])
        self.assertEqual(r["label"], "Open the menu")
        self.assertEqual(r["plainH"], 300)
        self.assertEqual(r["h"], 300 + round(r["band"]))
        self.assertTrue(r["svgHasLabel"])
        self.assertEqual(r["svgViewBox"].split()[3], str(300 + round(r["band"])))
        w, h, px = decode_png(r["png"])
        # The legend band shows the callout colour (#F2705E) somewhere below the shot.
        found = False
        for y in range(301, h):
            for x in range(0, 60):
                i = (y * w + x) * 4
                if abs(px[i] - 0xF2) < 20 and abs(px[i + 1] - 0x70) < 20 and abs(px[i + 2] - 0x5E) < 20:
                    found = True
                    break
            if found:
                break
        self.assertTrue(found, "legend badge drawn in the band")


if __name__ == "__main__":
    unittest.main()
