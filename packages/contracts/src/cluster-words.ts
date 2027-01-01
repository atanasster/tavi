/**
 * What the settings and the tools of the clusters are called and do, in Tavi's own words, written here once: a manifest
 * repeats none of them. What a board's own cluster has is worded by its maker.
 */

/** What a setting is called, by its element. */
export const SETTING_TITLES: Readonly<Record<string, string>> = {
  "LevelControl.CurrentLevel": "Brightness",
  "Speech.RoomNoise": "How noisy the room is",
  "Screen.Turned": "Turned by",
  "Screen.NightLevel": "Screen at rest at night",
  "Screen.NightFrom": "Night begins at",
  "Screen.NightUntil": "Night ends at",
  "Screen.DimAfter": "Screen dims after",
  "Screen.DarkAfter": "Screen goes dark on the battery after",
  "Pages.ShowsAnswers": "Shows answers on the screen",
  "Pages.ShowsPrices": "Shows the prices it keeps in view",
  "Pages.Tenths": "Shows tenths of a degree",
  "Pages.AnswerStays": "How long an answer stays on the screen",
  "Sampling.Every": "Measures every",
  "Cue.Shown": "Status light",
  "Cue.Level": "How bright the light is",
  "Cue.Colours": "Light while it listens",
  "Cue.Fade": "How the light fades while it thinks",
  "SetupButton.TapDoes": "A tap of its button",
  "SetupButton.HoldDoes": "Holding its button",
  "SetupButton.HoldS": "Hold for setup",
  "SetupButton.ResetHoldS": "Hold to forget its home",
  "SetupButton.OffHoldS": "Side button held to turn it off",
};
/** The level of a speaker. */
export const VOLUME_TITLE = "Volume";
/** A number that is added to what a sensor says, by the word of what it measures. */
export const OFFSET_TITLES: Readonly<Record<string, string>> = {
  temperature: "Temperature correction",
  humidity: "Humidity correction",
  pressure: "Pressure correction",
  light: "Light correction",
  co2: "CO2 correction",
};
export const OFFSET_TITLE = "Correction";

/** What a board says of itself is called, by its element: what is no reading, no state and no setting of it. */
export const TOLD_TITLES: Readonly<Record<string, string>> = {
  "Board.HeapFree": "Free memory",
  "Board.Rssi": "Wi-Fi signal",
  "Board.TempC": "Chip temperature",
  "GeneralDiagnostics.UpTime": "Running for",
  "Hearing.Muted": "Microphone muted",
  "PowerSource.BatChargeState": "Charging",
  "PowerSource.BatPercentRemaining": "Battery",
  "PowerSource.BatVoltage": "Battery voltage",
};

/** What a command is called, and what it does, for a person and for a model. */
export const COMMAND_WORDS: Readonly<Record<string, { readonly title: string; readonly says: string }>> = {
  "OnOff.On": { title: "Turn on", says: "Turns it on." },
  "OnOff.Off": { title: "Turn off", says: "Turns it off." },
  "ValveConfigurationAndControl.Open": { title: "Water", says: "Lets water through for some seconds." },
  "DoorLock.UnlockWithTimeout": { title: "Unlock", says: "Unlocks for some seconds, in which a person opens it. Then it locks again." },
  "Board.Stop": { title: "Stop", says: "Ends at once whatever it is doing: what runs stops, what is open closes." },
  "Move.Pose": { title: "Take a pose", says: "Moves to a pose it has been shown." },
  "Move.Gripper": { title: "Open or close the gripper", says: "Opens the gripper: 0 is closed, 100 is wide open." },
  "Sampling.Now": { title: "Measure now", says: "Measures at once, and sends what it found." },
};
