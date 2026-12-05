/**
 * LangChain sends a run's traces to LangSmith whenever one of these is `"true"` in the environment, read on every
 * run. Tavi never traces: a person who set one for another program would otherwise send their conversations to
 * a third party.
 */
const TRACING_SWITCHES = ["LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING_V2", "LANGSMITH_TRACING", "LANGCHAIN_TRACING"] as const;

/** Removes LangChain's tracing switches from `env` (the process's by default): its runs, and its children's, trace nothing. */
export function disableRemoteTracing(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of TRACING_SWITCHES) delete env[name];
}
