import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { appResources } from "@every-app/perimeter/registry";
import { describe, expect, it } from "vitest";
import { CloudflareTransport } from "./cf-rest/client";
import {
  ACCOUNT_ID,
  API,
  envelope,
  mockFetch,
  noSleep,
} from "./cf-rest/test/mockFetch";
import { resourceInstaller } from "./self-hosted-resources";

const WORKER = "every-acme-seo";

async function provision(
  originConnectionLimit: number | undefined,
  ...responses: Response[]
) {
  const sqlite = new DatabaseSync(":memory:");
  const { fetch, requests } = mockFetch(...responses);
  const manifest = {
    id: "seo",
    resources: { hyperdrive: [{ name: "HYPERDRIVE", originConnectionLimit }] },
  } as never;
  await resourceInstaller.provisionAppResources({
    cf: new CloudflareTransport({
      apiToken: "t",
      accountId: ACCOUNT_ID,
      fetch,
      sleep: noSleep,
    }),
    gatewayDb: {
      run: async (statements) =>
        statements.map(({ sql, params = [] }) =>
          (
            sqlite.prepare(sql).all(...(params as SQLInputValue[])) as Array<
              Record<string, unknown>
            >
          ).map((row) => ({ ...row })),
        ),
    },
    registration: {
      workerName: WORKER,
      resources: appResources({
        workerName: WORKER,
        manifest: JSON.stringify(manifest),
      }),
    },
    manifest,
    secrets: {
      POSTGRES_DATABASE_URL: "postgres://app:secret@db.example.com:5432/seo",
    },
    accountId: ACCOUNT_ID,
    sleep: noSleep,
  });
  return Promise.all(
    requests.map(async (request) =>
      request.method === "GET"
        ? [`GET ${request.url}`]
        : [`${request.method} ${request.url}`, await request.json()],
    ),
  );
}

const LIST = [`GET ${API}/hyperdrive/configs?per_page=100&page=1`];

const listed = (originConnectionLimit: number, cachingDisabled = true) =>
  envelope([
    {
      id: "hd-1",
      name: `${WORKER}--hyperdrive`,
      origin: {
        host: "db.example.com",
        port: 5432,
        database: "seo",
        user: "app",
        scheme: "postgres",
      },
      caching: { disabled: cachingDisabled },
      origin_connection_limit: originConnectionLimit,
    },
  ]);

describe("Hyperdrive origin connection limit", () => {
  it("creates the config with the limit", async () => {
    expect(await provision(20, envelope([]), envelope({ id: "hd-1" }))).toEqual(
      [
        LIST,
        [
          `POST ${API}/hyperdrive/configs`,
          {
            name: `${WORKER}--hyperdrive`,
            origin: {
              scheme: "postgres",
              host: "db.example.com",
              port: 5432,
              database: "seo",
              user: "app",
              password: "secret",
            },
            caching: { disabled: true },
            origin_connection_limit: 20,
          },
        ],
      ],
    );
  });

  it("edits a config whose limit differs", async () => {
    expect(await provision(10, listed(20), envelope({ id: "hd-1" }))).toEqual([
      LIST,
      [
        `PATCH ${API}/hyperdrive/configs/hd-1`,
        { caching: { disabled: true }, origin_connection_limit: 10 },
      ],
    ]);
  });

  it.each([
    [10, 10],
    [undefined, 10],
  ])(
    "for a limit of %s on a config at %s, only lists the configs",
    async (limit, current) => {
      expect(await provision(limit, listed(current))).toEqual([LIST]);
    },
  );

  it("keeps a limit set outside the manifest when it turns caching off", async () => {
    expect(
      await provision(undefined, listed(10, false), envelope({ id: "hd-1" })),
    ).toEqual([
      LIST,
      [`PATCH ${API}/hyperdrive/configs/hd-1`, { caching: { disabled: true } }],
    ]);
  });
});
