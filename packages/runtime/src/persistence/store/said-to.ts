/**
 * SQL for what the device a turn was said to is called: the turn's operation key names a device served by name
 * (`deviceOperationKey`), and one taken out since is called by its id. Null for a turn said to none, and for a key of
 * that form which no device's id is in.
 */
export const saidToSql = (key: string): string => {
  const id = `substr(${key}, 8, instr(substr(${key}, 8), ':') - 1)`;
  return `CASE WHEN ${key} GLOB 'device:?*:?*' AND length(${id}) <= 32 THEN COALESCE((SELECT said.name FROM tavi_devices said WHERE said.id = ${id}), ${id}) END`;
};
