// The touch probe: run in a page as the overflow probe is, on a touch screen, it lists each control of a setting's row,
// or of the dialog open over them, that a thumb could miss: one that does not answer a press 21px above, below, left
// and right of its middle (just inside a 44px target). What is drawn may be smaller; what can be pressed may not. It
// scrolls each into view and changes nothing else.
(() => {
  const REACH = 21;
  const findings = [];
  const dialog = document.querySelector("dialog[open]");
  const CONTROL = ":is(a, button, input, textarea, summary)";
  const controls = dialog === null ? document.querySelectorAll(`.setting-rows ${CONTROL}`) : dialog.querySelectorAll(CONTROL);
  for (const control of controls) {
    if (control.closest("[aria-hidden=true]") !== null || control.classList.contains("visually-hidden")) continue;
    control.scrollIntoView({ block: "center", behavior: "instant" });
    const box = control.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const missed = [
      [0, -REACH],
      [0, REACH],
      [-REACH, 0],
      [REACH, 0],
    ].filter(([x, y]) => {
      const hit = document.elementFromPoint(middle.x + x, middle.y + y);
      return hit === null || !control.contains(hit);
    });
    if (missed.length === 0) continue;
    findings.push({
      kind: "small-target",
      text: (control.getAttribute("aria-label") ?? control.textContent ?? "").trim().slice(0, 80),
      selector: `${control.tagName.toLowerCase()}.${[...control.classList].join(".")}`,
      detail: `drawn ${Math.round(box.width)}×${Math.round(box.height)}, missed at ${missed.map((at) => at.join(",")).join(" ")}`,
    });
  }
  return findings;
})();
