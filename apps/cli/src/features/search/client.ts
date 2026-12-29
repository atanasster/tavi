import { emitError, jsonText } from "../../cli/output.js";
import { EXIT, reportCommandFailure } from "../../cli/exit.js";
import { terminalText } from "../../shared/terminal-text.js";
import {
  DEFAULT_WORKSPACE_ID,
  TaviError,
  type SearchOrder,
  type SearchProviderConfig,
  type SearchWriteResult,
  type WebSearchResult,
  type WebSearchKind,
} from "@tavi/contracts";
import { definedOnly, nowTimestamp, plural } from "@tavi/contracts/util";
import { createLocalCredentialStore } from "../credentials/store.js";
import { createWebSearchAdapter, searchKeyProblem } from "./web-search.js";
import type { SearchCommandOptions } from "./parse.js";
import { saveSearchOrder, searchOrder, webProviderChoices } from "./provider-config.js";
import { type CliIo, printUnreadableWarning } from "../../cli/io.js";
import { configOnOwner } from "../../cli/owner.js";
import { type ResolvedDataDirectory, withStorePreservingOwnership } from "../../cli/store.js";

/**
 * `tavi search`: the web search providers — on a live owner over
 * IPC, otherwise directly — tested through the same adapter `web_search` uses:
 * on an owner with its credential chain, offline with the credentials
 * directory's keys.
 */
export async function searchCommand(options: ResolvedDataDirectory<SearchCommandOptions>, io: CliIo): Promise<number> {
  const print = (value: unknown, text: string): void => io.stdout(options.format === "json" ? jsonText(value) : text);
  const describe = (provider: SearchProviderConfig): string =>
    `${provider.providerId}\t${provider.kind}\t${provider.baseUrl ?? (provider.credentialRef === undefined ? "(keyless)" : `credential ${provider.credentialRef}`)}\t${provider.enabled ? "enabled" : "disabled"}\n`;
  const printAnswer = (answer: WebSearchResult): void =>
    print(
      answer,
      terminalText(
        `${options.providerId} answered with ${plural(answer.sources.length, "result")}${answer.content === undefined ? "" : `, and: ${answer.content.slice(0, 200)}`}\n` +
          answer.sources.map((entry) => `  ${entry.title ?? new URL(entry.url).hostname}\n    ${entry.url}\n`).join(""),
      ),
    );
  // `order` with nothing to save says what it is, as `list` answers it.
  const saysOrder = options.action === "order" && options.providers === undefined && options.reset !== true;
  const action = saysOrder ? "list" : options.action;
  const orderText = ({ asked, missing = [] }: SearchOrder): string =>
    missing.length > 0
      ? `nothing is searched: the order names ${missing.join(", ")}, turned off or gone; turn it on, or save another order with \`tavi search order <id>\`\n`
      : asked.length > 0
        ? `asked in this order: ${asked.join(", ")}\n`
        : "nothing is searched: turn a provider on, or with several say which is asked first with `tavi search order <id> <id>`\n";
  /** Says beside an answer that no search is made with the providers as they are; an older owner does not know. */
  const noteOrder = (order: SearchOrder | undefined, providers: readonly SearchProviderConfig[]): void => {
    if (order === undefined || !providers.some((provider) => provider.enabled)) return;
    if (order.asked.length === 0 || order.missing !== undefined) io.stderr(`note: ${orderText(order)}`);
  };
  const printOrder = (order: SearchOrder): void => print(order, orderText(order));
  const printList = (listed: {
    readonly providers: readonly SearchProviderConfig[];
    readonly unreadable?: readonly string[];
    readonly order?: SearchOrder;
  }): void => {
    const unreadable = listed.unreadable ?? [];
    print(
      listed,
      listed.providers.length === 0
        ? "no search provider is configured; add one with `tavi search add`\n"
        : listed.providers.map(describe).join(""),
    );
    // One line a provider is what a script reads: that nothing is searched yet is said beside it.
    noteOrder(listed.order, listed.providers);
    printUnreadableWarning(io, "search provider(s)", unreadable, "Remove them with `tavi search remove <id>`, or restore a backup.");
  };
  const onOwner = await configOnOwner(options.dataDirectory, "search", io, {
    label: `tavi search ${options.action}`,
    mutates: action !== "list" && action !== "test",
    build: () => ({
      action,
      ...definedOnly({
        providers: options.providers === undefined ? undefined : [...options.providers],
        workspaceId: options.workspaceId,
        providerId: options.providerId,
        // An unknown kind is the owner's to refuse, as the offline command does.
        kind: options.kind as WebSearchKind | undefined,
        credentialRef: options.credentialRef,
        baseUrl: options.baseUrl,
        query: options.query,
      }),
    }),
    render: (result) => {
      if (saysOrder) {
        const { order } = result as { order?: SearchOrder };
        if (order === undefined) {
          io.stderr("the running `tavi serve` is an older one that does not know the order; restart it\n");
          return EXIT.unavailable;
        }
        printOrder(order);
        return EXIT.ok;
      }
      if (options.action === "list") {
        const listed = result as {
          providers: readonly SearchProviderConfig[];
          unreadable?: readonly string[];
          truncated?: boolean;
          order?: SearchOrder;
        };
        printList(listed);
        if (listed.truncated === true) io.stderr("note: the owner listed only the first providers\n");
        return EXIT.ok;
      }
      if (options.action === "test") {
        printAnswer(result as WebSearchResult);
        return EXIT.ok;
      }
      // As offline: the provider (or what was removed), not the owner's envelope.
      const { result: written, restartRequired } = result as SearchWriteResult;
      if (options.action === "order") printOrder(written as SearchOrder);
      else if (options.action === "remove") print(written, `removed ${options.providerId}\n`);
      else print(written, describe(written as SearchProviderConfig));
      if (restartRequired) {
        io.stderr("note: provider instances activate at startup; restart `tavi serve` to use this configuration\n");
      }
      return EXIT.ok;
    },
    // A failed test search is reported as offline — its code, then its words —
    // and is exit 1 whatever the provider did; a provider that does not exist
    // is exit 4, and a malformed request exit 2.
    ...(options.action === "test"
      ? {
          refusal: (code: string | undefined, message: string) =>
            code === "NOT_FOUND"
              ? { line: message, exit: EXIT.unavailable }
              : code === "INVALID_INPUT"
                ? { line: message, exit: EXIT.usage }
                : { line: `${code ?? "UNAVAILABLE"}: ${message}`, exit: EXIT.taskFailed },
        }
      : {}),
  });
  if (onOwner !== undefined) {
    if (onOwner === EXIT.ok && (action === "add" || action === "enable"))
      await configOnOwner(options.dataDirectory, "search", io, {
        label: "tavi search list",
        mutates: false,
        build: () => ({ action: "list" }),
        render: (result) => {
          const { order, providers } = result as { providers: readonly SearchProviderConfig[]; order?: SearchOrder };
          noteOrder(order, providers);
          return EXIT.ok;
        },
      });
    return onOwner;
  }
  const notFound = (providerId: string): number => {
    io.stderr(`no search provider ${JSON.stringify(providerId)} is configured (\`tavi search list\`)\n`);
    return EXIT.unavailable;
  };
  let tested: SearchProviderConfig | undefined;
  try {
    const code = await withStorePreservingOwnership(options.dataDirectory, async (store) => {
      const providers = store.asPort().repositories.searchProviders;
      const now = nowTimestamp();
      const choices = webProviderChoices(options.dataDirectory);
      if (options.action === "list" || options.action === "order") {
        const { providers: all, unreadable } = await providers.list();
        const workspaceId = options.workspaceId ?? DEFAULT_WORKSPACE_ID;
        const enabled = all.filter((provider) => provider.enabled).map((provider) => provider.providerId);
        if (options.action === "order" && !saysOrder) {
          // An owner refuses to start with a choice for a workspace it does not have.
          if (workspaceId !== DEFAULT_WORKSPACE_ID && !choices.workspaces().includes(workspaceId))
            throw new TaviError("INVALID_INPUT", `whether there is a workspace ${workspaceId} is known only while \`tavi serve\` runs`);
          printOrder(saveSearchOrder(choices, workspaceId, options.providers, enabled));
          return EXIT.ok;
        }
        const order = searchOrder(choices, workspaceId, enabled);
        if (saysOrder) printOrder(order);
        else printList({ providers: all, order, ...(unreadable.length === 0 ? {} : { unreadable }) });
        return EXIT.ok;
      }
      const providerId = options.providerId;
      // Every action but list names one: the parser asks for it.
      if (providerId === undefined) throw new TaviError("INVALID_INPUT", `tavi search ${options.action} needs a provider id`);
      if (options.action !== "test") choices.check();
      const noteNow = async (): Promise<void> => {
        const { providers: all } = await providers.list();
        const enabled = all.filter((provider) => provider.enabled).map((provider) => provider.providerId);
        noteOrder(searchOrder(choices, DEFAULT_WORKSPACE_ID, enabled), all);
      };
      switch (options.action) {
        case "add": {
          // The owner's rule, offline too: a search key under a search reference that no model connection holds.
          if (options.credentialRef !== undefined) {
            // No launcher runs offline: the stored connections and providers are what can hold a key.
            const problem = searchKeyProblem(
              {
                connections: await store.asPort().repositories.modelConfig.listConnections(),
                launcherBindings: [],
                providers: (await providers.list()).providers,
              },
              options.kind as WebSearchKind,
              options.credentialRef,
            );
            if (problem !== undefined) {
              emitError(io, problem);
              return EXIT.usage;
            }
          }
          const added = await providers.add({
            providerId,
            kind: options.kind as WebSearchKind,
            ...(options.credentialRef === undefined ? {} : { credentialRef: options.credentialRef }),
            ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
            enabled: true,
            now,
          });
          choices.offered(providerId);
          print(added, describe(added));
          await noteNow();
          return EXIT.ok;
        }
        case "remove":
          if (!(await providers.remove(providerId))) return notFound(providerId);
          choices.withdrawn(providerId);
          print({ removed: providerId }, `removed ${providerId}\n`);
          return EXIT.ok;
        case "enable":
        case "disable": {
          if (!(await providers.setEnabled(providerId, options.action === "enable", now))) return notFound(providerId);
          if (options.action === "enable") choices.offered(providerId);
          else choices.withdrawn(providerId);
          const updated = await providers.get(providerId);
          if (updated === undefined) return notFound(providerId);
          print(updated, describe(updated));
          if (options.action === "enable") await noteNow();
          return EXIT.ok;
        }
        case "test": {
          // Read here; searched below, once the data directory is let go — a
          // provider can take its whole deadline, and nothing else should wait on it.
          tested = await providers.get(providerId);
          if (tested === undefined) return notFound(providerId);
          // The owner's test-time rule, offline too: a provider stored
          // before it, or whose key a model connection took since, does not send that key.
          if (tested.credentialRef !== undefined) {
            const problem = searchKeyProblem(
              {
                connections: await store.asPort().repositories.modelConfig.listConnections(),
                launcherBindings: [],
                providers: (await providers.list()).providers,
              },
              tested.kind,
              tested.credentialRef,
            );
            if (problem !== undefined) {
              emitError(io, problem);
              return EXIT.usage;
            }
          }
          return undefined;
        }
      }
    });
    if (code !== undefined) return code;
  } catch (error) {
    return reportCommandFailure(error, io, `tavi search ${options.action}`);
  }
  // test: one search, through the adapter web_search uses (bounded by its own deadline), with the credentials directory's keys.
  const credentials = createLocalCredentialStore(options.dataDirectory);
  // Read above for a test, the only action that reaches here.
  if (tested === undefined)
    return reportCommandFailure(new TaviError("INTERNAL", "no search provider was read to test"), io, `tavi search ${options.action}`);
  const adapter = createWebSearchAdapter(tested, { readSecret: (reference) => credentials.getSecret(reference) });
  try {
    printAnswer(await adapter.search({ query: options.query ?? "tavi", maxResults: 5 }, new AbortController().signal));
    return EXIT.ok;
  } catch (error) {
    const failure = TaviError.from(error);
    io.stderr(`${failure.code}: ${terminalText(failure.message)}\n`);
    return EXIT.taskFailed;
  }
}
