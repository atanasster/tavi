/** The tools that read and change the home's lights, plugs, switches and meters, and say what they draw. */
export const THINGS_TOOL_ID = "home.things";
export const THINGS_SET_TOOL_ID = "home.set";
export const THINGS_POWER_TOOL_ID = "home.power";
/** How the id of a call begins that a turn makes before its first model step (`AdmitInput.firstCalls`). */
export const FIRST_CALL_ID = "first";

/** The ways in of the home's own Home Assistant and its broker: a home has one of each. */
export const HOME_ASSISTANT_WAY = "ha:home";
export const MQTT_WAY = "mqtt:home";
/** Whether a way in is one of these, which a list says by its own name. */
export const isSystem = (way: string): boolean => way === HOME_ASSISTANT_WAY || way === MQTT_WAY;
