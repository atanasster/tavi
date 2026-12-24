import { RoutineCreateSchema, routineDefaults, type RoutineCreateInput } from "@tavi/contracts";

/** A routine that looks for news each morning, with `connectionId`'s model. */
export function dailyRoutine(name: string, connectionId: string, operationKey = `create-${name}`): RoutineCreateInput {
  const policy = { primary: { connectionId, model: "v1" }, fallbacks: [] };
  return RoutineCreateSchema.parse({
    ...routineDefaults("UTC"),
    operationKey,
    name,
    objective: "Find news",
    agent: { agentId: "news", name: "News", instructions: "Research" },
    models: { research: policy, synthesis: policy },
    skills: [],
    triggers: [{ id: "daily", kind: "daily", at: "09:00", timezone: "UTC" }],
    permissions: { revision: 1, researchTools: ["web_search"], allowedHosts: [], networkMode: "open_web" },
  });
}
