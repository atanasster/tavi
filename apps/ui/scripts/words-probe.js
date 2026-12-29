// The words probe: run in a page as the overflow probe is, it lists the words of Tavi's inside that a page of Settings
// shows to everybody: a name of a part of Tavi in place of what it is to a person, and a terminal command or a flag of
// one. ("Role" is no such word: it is what a person is here, and a model's part is a job.) Both may
// stand under Details, which is where whoever wants them looks.
(() => {
  const INSIDE = {
    en: /\b(?:owner|workspaces?|host zone|principal|credentials?|untrusted|taint|grants?|instances?|endpoints?|prob(?:e|ed|ing)|revision)\b/iu,
    bg: /собственик|работн\p{L}+ пространств|часова зона на хоста|данни за достъп|непроверено съдържание|инстанци|сървърът на tavi/iu,
  }[document.documentElement.lang];
  const COMMAND = /\btavi [a-z]+(?:[ -]|$)|(?<![\p{L}\d-])--[a-z][a-z-]+/u;
  const findings = [];
  const root = document.querySelector("dialog[open]") ?? document.querySelector(".settings");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.data.trim();
    const at = node.parentElement;
    // What a field holds is its writer's, or the text that the model reads.
    if (text === "" || at.tagName === "TEXTAREA" || !at.checkVisibility()) continue;
    if (at.closest("details") !== null && at.closest("summary") === null) continue;
    const word = INSIDE?.exec(text)?.[0] ?? COMMAND.exec(text)?.[0];
    if (word === undefined) continue;
    findings.push({
      kind: "inside-word",
      text: text.slice(0, 120),
      selector: `${at.tagName.toLowerCase()}.${[...at.classList].join(".")}`,
      detail: word,
    });
  }
  return findings;
})();
