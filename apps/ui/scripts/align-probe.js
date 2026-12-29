// The alignment probe: run in a page (Playwright's `page.evaluate`, or pasted into a browser console), it lists each
// field whose label and control are not laid out together. The overflow probe looks for words that do not fit; this one
// for controls in the wrong place:
//
// - `adrift`: a control under its label that does not start at the label's left edge (a select in the middle of a form);
// - `run-in`: a control on its label's own line with no space between them, or with another field's label straight after
//   it on that line (fields with nothing around them, one after another as words are);
// - `touching`: what follows a field with no space between them (a form's button right under its last box);
// - `uneven`: two fields side by side in one form of which one sits lower.
//
// It returns `[{ kind, text, selector, detail }]`, as the overflow probe does, and reads nothing but the page.
(() => {
  const findings = [];
  const NEAR = 3;
  const seen = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== "hidden";
  };
  const words = (element) => (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const selectorOf = (element) => {
    const parts = [];
    for (let at = element; at !== null && at !== document.body && parts.length < 4; at = at.parentElement) {
      const classes = [...at.classList].slice(0, 2).join(".");
      parts.unshift(`${at.tagName.toLowerCase()}${classes === "" ? "" : `.${classes}`}`);
    }
    return parts.join(" > ");
  };
  const add = (kind, element, detail) => findings.push({ kind, text: words(element), selector: selectorOf(element), detail });
  const fields = [...document.querySelectorAll(":is(.settings, .modal) label[for]")]
    .filter(seen)
    .map((label) => ({ label, control: document.getElementById(label.htmlFor) }))
    .filter(
      ({ control }) => control !== null && seen(control) && !control.matches("input[type=checkbox], input[type=radio], [role=switch]"),
    )
    .map(({ label, control }) => {
      // A field drawn inside a box of its own (a password and its eye) is placed as that box.
      const box = control.closest(".password") ?? control;
      // A row's name and its help are one block of words, which the control stands beside or under.
      const words = label.closest(".setting-words") ?? label;
      return { label, says: words.getBoundingClientRect(), holds: box.getBoundingClientRect() };
    });
  const sameLine = (a, b) => a.top < b.bottom - NEAR && b.top < a.bottom - NEAR;
  for (const { label, says, holds } of fields) {
    if (!sameLine(says, holds)) {
      if (Math.abs(says.left - holds.left) > NEAR) add("adrift", label, `${Math.round(holds.left - says.left)}px from its label's edge`);
      continue;
    }
    const gap = holds.left - says.right;
    if (gap >= 0 && gap < 4) add("run-in", label, `${Math.round(gap)}px after its label`);
    const next = fields.find((other) => other.label !== label && sameLine(other.says, holds) && other.says.left >= holds.right - 1);
    if (next !== undefined && next.says.left - holds.right < 8) add("run-in", next.label, "straight after another field");
  }
  for (const block of document.querySelectorAll(":is(.settings, .modal) .field-block")) {
    const next = block.nextElementSibling;
    if (next === null || !seen(block) || !seen(next)) continue;
    const [here, there] = [block.getBoundingClientRect(), next.getBoundingClientRect()];
    if (there.top >= here.bottom - 1 && there.top - here.bottom < 4)
      add("touching", next, `${Math.round(there.top - here.bottom)}px under a field`);
  }
  for (const form of document.querySelectorAll(".settings-fields")) {
    const labels = [...form.querySelectorAll(":scope > label:not(:has(input[type=checkbox]))")].filter(seen);
    labels.forEach((label, index) => {
      const [here, there] = [label, labels[index + 1]].map((one) => one?.getBoundingClientRect());
      if (there === undefined || there.left <= here.left + NEAR || there.top >= here.bottom) return;
      if (Math.abs(there.top - here.top) > 1)
        add("uneven", labels[index + 1], `${Math.round(there.top - here.top)}px lower than its neighbour`);
    });
  }
  return findings;
})();
