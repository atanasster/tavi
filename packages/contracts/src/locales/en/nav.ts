/**
 * The `core` words for the canvas's places, in English: its routes, Settings' views and the Command Center's
 * sections, as its navigation labels them, and a menu path through them ("Settings → Models"). The canvas's nav
 * reads these keys, and every message that names a place builds its path from them (`navPath`, `navPathIn`), so a
 * path in a message always says what the nav says.
 */
export const nav = {
  /** A menu path, each place as its nav labels it. */
  "nav.path.two": "{first} → {second}",
  "nav.path.three": "{first} → {second} → {third}",
  // The routes.
  "nav.route.chat": "Chat",
  "nav.route.ideas": "Ideas",
  "nav.route.center": "Center",
  "nav.route.settings": "Settings",
  /** The Center's full name, as its sidebar's heading says it. */
  "nav.route.commandCenter": "Command Center",
  // Settings' views.
  "nav.settings.overview": "Overview",
  "nav.settings.account": "Account",
  "nav.settings.memory": "Memory",
  "nav.settings.people": "People",
  "nav.settings.hardware": "Home devices",
  "nav.settings.access": "Access",
  "nav.settings.models": "Models",
  "nav.settings.instructions": "Instructions",
  "nav.settings.abilities": "Abilities",
  "nav.settings.apps": "Apps",
  "nav.settings.permissions": "Permissions",
  "nav.settings.advanced": "Advanced",
  // The pages under Abilities, Advanced and Apps.
  "nav.abilities.search": "Web search",
  "nav.abilities.browser": "Web browser",
  "nav.abilities.flights": "Flights",
  "nav.abilities.prices": "Share prices",
  "nav.abilities.video": "Video",
  "nav.abilities.ideas": "Ideas",
  "nav.advanced.plugins": "Plugins",
  "nav.advanced.keys": "Stored keys",
  "nav.apps.discover": "Find an app",
  "nav.apps.incoming": "Address for incoming messages",
  // The Command Center's sections, and the rail's.
  "nav.center.activity": "Activity",
  "nav.center.approvals": "Approvals",
  "nav.center.schedule": "Schedule",
  "nav.center.heartbeat": "Heartbeat",
  "nav.center.identity": "Memory & skills",
  "nav.center.browser": "Browser",
  "nav.center.waitingOnYou": "Waiting on you",
  "nav.center.servers": "Servers",
} as const;
