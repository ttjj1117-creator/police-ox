import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { explanationSyncFixture } from "./fixtures/explanation-sync";
import { syntheticRealPackage } from "./fixtures/lieutenant";
import { prepareWhitespaceRevision } from "../src/original/whitespace";
import {
  questionFingerprint,
  targetText,
} from "../src/original/explanations/contract";
import { ExplanationSyncRepository } from "../src/original/explanations/sync";
import { SharedLibrary } from "../src/original/sync/shared-library";
import {
  correctionHash,
  prepareCorrection,
  syncSharedCorrection,
  type CorrectionPlan,
} from "../src/original/sync/shared-corrections";
import {
  SyncAccountStore,
  accountStateKey,
  syncMetaKey,
  emptySyncLocal,
} from "../src/original/sync/local";
import {
  initialOriginalState,
  defaultSelection,
  startSession,
  answer,
  finish,
} from "../src/original/engine";
import { CloudController } from "../src/original/sync/controller";
import { SupabaseTransport } from "../src/original/sync/transport";
import { syncExplanationLibraries } from "../src/original/explanations/sync-runner";

vi.mock("../src/original/explanations/sync-runner", () => ({
  cancelExplanationSyncWorker: vi.fn(),
  syncExplanationLibraries: vi
    .fn()
    .mockResolvedValue({ legacy: 0, instructor: 0 }),
}));
const config = {
  url: "https://correction.example.invalid",
  key: "sb_publishable_TEST",
};
it("uses only existing authenticated manifest/two-file paths, corrects the planned subset, and rejects a missing plan", async () => {
  const f = await fixture(),
    extra = syntheticRealPackage("lieut");
  for (const includePlan of [true, false]) {
    const payload = includePlan
      ? { packages: [f.after, extra], correctionPlan: f.plan }
      : { packages: [f.after, extra] };
    const compress = (v: unknown) => {
      const bytes = new Uint8Array(gzipSync(JSON.stringify(v)));
      return {
        bytes,
        ref: {
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      };
    };
    const q = compress(payload),
      e = compress(f.bundle),
      releaseId = createHash("sha256")
        .update(`${q.ref.sha256}:${e.ref.sha256}`)
        .digest("hex");
    const paths: string[] = [];
    const source = new SharedLibrary(config, auth, async (input, init) => {
      const pathname = new URL(String(input)).pathname;
      paths.push(pathname);
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer " + auth.access_token,
      );
      if (pathname.endsWith("/current.json"))
        return Response.json({
          version: 1,
          releaseId,
          questions: q.ref,
          explanations: e.ref,
        });
      expect(pathname).toMatch(
        new RegExp(
          `/releases/${releaseId}/(questions|explanations)\\.json\\.gz$`,
        ),
      );
      return new Response(
        pathname.endsWith("questions.json.gz") ? q.bytes : e.bytes,
      );
    });
    const { store, repository } = await stores(f.snapshot),
      operation = syncSharedCorrection(owner, auth, config, store, () => true, {
        source,
        repository,
        approved: [releaseId],
      });
    if (includePlan) {
      expect(await operation).toBe(true);
      expect((await store.read(owner)).state.data.questions).toEqual(
        f.after.questions,
      );
    } else {
      await expect(operation).rejects.toThrow();
      expect((await store.read(owner)).state).toEqual(f.snapshot.state);
    }
    expect(paths).toHaveLength(3);
    expect(paths.every((p) => !p.includes("corrections/"))).toBe(true);
  }
});
const uid = "11111111-1111-4111-8111-111111111111",
  owner = config.url + "|" + uid;
const auth = {
  access_token: "TEST_ONLY_access",
  refresh_token: "TEST_ONLY_refresh",
  expires_at: 2_000_000_000,
  user: { id: uid },
};
const resources: { close: () => Promise<void> }[] = [];
beforeEach(() => {
  // This suite supplies its correction feed explicitly. The unrelated default
  // addition feed is absent in these synthetic accounts; never use real HTTP.
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).startsWith(`${config.url}/storage/v1/object/authenticated/police-ox-shared/current.json`))
      return new Response(null, { status: 404 });
    throw Error("Unexpected external request in isolated correction test");
  }));
  vi.mocked(syncExplanationLibraries).mockResolvedValue({
    legacy: 0,
    instructor: 0,
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(resources.splice(0).map((r) => r.close()));
});
async function fixture() {
  const f = await explanationSyncFixture(),
    raw = structuredClone(f.source),
    first = raw.questions[0];
  const text = first.body.find((b) => b.type === "text")!;
  if (text.type === "text") text.text += " ";
  const after = prepareWhitespaceRevision(f.source, raw),
    q = after.questions[0];
  const legacy = structuredClone(f.legacy);
  legacy.packageId += "_rebound";
  legacy.packageVersion = 1;
  legacy.explanations = legacy.explanations
    .filter((e) => e.questionId === q.id)
    .map((e) => ({
      ...e,
      id: e.id + "_rebound",
      questionRevision: q.revision,
    }));
  for (const e of legacy.explanations) {
    e.questionFingerprint = await questionFingerprint(q, after.assets);
    e.expectedText = targetText(q, e.selector);
  }
  legacy.scope.questionIds = [q.id];
  legacy.scope.subjectIds = [q.subjectId];
  const instructor = structuredClone(f.instructor);
  instructor.packageId += "_rebound";
  for (const r of instructor.records) {
    r.id += "_rebound";
    r.questionRevision = q.revision;
    r.questionFingerprint = await questionFingerprint(q, after.assets);
    for (const t of r.scope.targets) t.expectedText = targetText(q, t.selector);
  }
  const bundle = {
      legacy: [f.legacy, legacy],
      instructor: [f.instructor, instructor],
    },
    questions = { packages: [after] };
  const plan: CorrectionPlan = {
    format: "police-shared-correction-plan",
    version: 1,
    questions: [],
    packages: [
      {
        id: after.packageId,
        before: await correctionHash(f.source),
        after: await correctionHash(after),
      },
    ],
    libraries: [],
    bindings: [],
  };
  for (const [i, q] of after.questions.entries())
    plan.questions.push({
      id: q.id,
      before: await correctionHash(f.source.questions[i]),
      after: await correctionHash(q),
      mode: i === 0 ? "whitespace" : "unchanged",
    });
  for (const kind of ["legacy", "instructor"] as const) {
    for (const [i, p] of bundle[kind].entries())
      plan.libraries.push({
        kind,
        id: p.packageId,
        sha256: await correctionHash(p),
        role: i === 0 ? "baseline" : "rebound",
        baselineId: i === 0 ? null : bundle[kind][0].packageId,
      });
    const records =
      kind === "legacy" ? legacy.explanations : instructor.records;
    for (const r of records)
      plan.bindings.push({
        kind,
        beforePackageId: bundle[kind][0].packageId,
        beforeRecordId: r.id.replace(/_rebound$/, ""),
        afterPackageId: bundle[kind][1].packageId,
        afterRecordId: r.id,
      });
  }
  const state = initialOriginalState("real");
  state.data = {
    questions: f.source.questions,
    assets: f.source.assets,
    packages: [f.source],
  };
  const session = startSession(
    state,
    "real",
    { ...defaultSelection, limit: 1 },
    "study",
  );
  answer(state, session.id, 2);
  finish(state, session.id);
  state.marks[session.questions[0].id] = true;
  const snapshot = { generation: 0, state, meta: emptySyncLocal() };
  return { f, after, bundle, questions, plan, snapshot };
}
async function channel(
  f: Awaited<ReturnType<typeof fixture>>,
  authFor = auth,
  kindOfChannel: "existing" | "separate" = "separate",
) {
  const compress = (v: unknown) => {
    const b = new Uint8Array(gzipSync(JSON.stringify(v)));
    return {
      body: b,
      ref: {
        bytes: b.length,
        sha256: createHash("sha256").update(b).digest("hex"),
      },
    };
  };
  const parts = {
    plan: compress(f.plan),
    questions: compress(
      kindOfChannel === "existing"
        ? { ...f.questions, correctionPlan: f.plan }
        : f.questions,
    ),
    explanations: compress(f.bundle),
  };
  const releaseId = createHash("sha256")
    .update(
      kindOfChannel === "existing"
        ? `${parts.questions.ref.sha256}:${parts.explanations.ref.sha256}`
        : `${parts.plan.ref.sha256}:${parts.questions.ref.sha256}:${parts.explanations.ref.sha256}`,
    )
    .digest("hex");
  const manifest = {
    version: 1 as const,
    releaseId,
    ...(kindOfChannel === "separate" ? { plan: parts.plan.ref } : {}),
    questions: parts.questions.ref,
    explanations: parts.explanations.ref,
  };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer " + authFor.access_token,
    );
    const p = new URL(String(input)).pathname;
    if (
      p.endsWith(
        kindOfChannel === "separate"
          ? "/corrections/current.json"
          : "/current.json",
      )
    )
      return Response.json(manifest);
    const kind = p
      .split("/")
      .at(-1)
      ?.replace(".json.gz", "") as keyof typeof parts;
    if (
      parts[kind] &&
      p.includes(
        `${kindOfChannel === "separate" ? "/corrections" : ""}/releases/${releaseId}/`,
      )
    )
      return new Response(parts[kind].body);
    throw Error("unexpected test object");
  });
  return {
    source: new SharedLibrary(config, authFor, fetcher),
    releaseId,
    fetcher,
  };
}
async function stores(
  snapshot: Awaited<ReturnType<typeof fixture>>["snapshot"],
  account = owner,
) {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const store = new SyncAccountStore("correction-" + crypto.randomUUID()),
    repository = new ExplanationSyncRepository(new IDBFactory());
  resources.push(store, repository);
  await store.setValue(accountStateKey(account), {
    generation: 0,
    state: snapshot.state,
  });
  await store.setValue(syncMetaKey(account), snapshot.meta);
  return { store, repository };
}
it("blocks all production activation without a pinned release, then preserves old/new libraries, records and replay", async () => {
  const f = await fixture(),
    c = await channel(f),
    { store, repository } = await stores(f.snapshot);
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [],
    }),
  ).toBe(false);
  expect(c.fetcher).not.toHaveBeenCalled();
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    }),
  ).toBe(true);
  const saved = await store.read(owner),
    libraries = await repository.read(owner);
  expect(saved.state.data.questions).toEqual(f.after.questions);
  expect(saved.state.sessions).toEqual(f.snapshot.state.sessions);
  expect(saved.state.attempts).toEqual(f.snapshot.state.attempts);
  expect(libraries.bundle.legacy).toHaveLength(2);
  expect(libraries.bundle.instructor).toHaveLength(2);
  expect(
    libraries.bundle.legacy.find((p) => p.packageId === f.f.legacy.packageId),
  ).toEqual(f.f.legacy);
  const calls = c.fetcher.mock.calls.length;
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    }),
  ).toBe(false);
  expect(c.fetcher).toHaveBeenCalledTimes(calls);
});
it("permits only field-local Unicode spacing in rebound prose and image captions", async () => {
  const f = await fixture();
  const [prior, next] = f.bundle.instructor;
  const record = next.records[0];
  const block = record.blocks[0];
  if (block.type !== "text") throw Error("Missing synthetic text");
  const assetId = "TEST_ONLY_table";
  const base64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const bytes = Buffer.from(base64, "base64");
  for (const p of [prior, next]) {
    p.assets.push({
      assetId,
      mimeType: "image/png",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      relativePath: "TEST_ONLY.png",
      byteSize: bytes.length,
      documentId: record.documentId,
      location: record.locations[0],
      alt: "TEST_ONLY",
      base64,
    });
    p.records[0].blocks.push({
      type: "image",
      role: "source_layout",
      assetId,
      alt: "TEST_ONLY 도형 표",
      locations: record.locations,
    });
  }
  const caption = record.blocks[1];
  if (caption.type !== "image") throw Error("Missing synthetic image");
  caption.alt = "TEST_ONLY 도형표";
  block.text = block.text.replace(" ", "\n\u2009");
  const legacy = f.bundle.legacy[1];
  legacy.explanations[0].explanation += "\u00a0";
  for (const p of [prior, next, legacy])
    f.plan.libraries.find((row) => row.id === p.packageId)!.sha256 =
      await correctionHash(p);
  const prepared = await prepareCorrection(
    f.snapshot,
    f.plan,
    f.questions,
    f.bundle,
  );
  expect(prepared.bundle.instructor).toEqual([prior, next]);
  expect(prepared.bundle.legacy[1]).toEqual(legacy);
});
it("rejects invisible insertions, cross-block transfers, retargeting and extraction edits", async () => {
  const f = await fixture();
  for (const change of ["invisible", "transfer", "selector", "evidence"] as const) {
    const bundle = structuredClone(f.bundle);
    const [prior, next] = bundle.instructor;
    const record = next.records[0];
    const block = record.blocks[0];
    if (block.type !== "text") throw Error("Missing synthetic text");
    if (change === "invisible") block.text += "\u200b";
    if (change === "transfer") {
      prior.records[0].blocks.push({ ...block, text: "XYZ" });
      record.blocks.push({ ...block, text: "YZ" });
      block.text += "X";
    }
    if (change === "selector") {
      const selector = { kind: "choice", number: 2 } as const;
      record.scope.targets[0] = {
        selector,
        expectedText: targetText(f.after.questions[0], selector),
      };
    }
    if (change === "evidence") record.extraction.method += " ";
    for (const p of [prior, next])
      f.plan.libraries.find((row) => row.id === p.packageId)!.sha256 =
        await correctionHash(p);
    await expect(
      prepareCorrection(f.snapshot, f.plan, f.questions, bundle),
    ).rejects.toThrow(/해설 문장/);
  }
});
it("rejects private edits, QA promotion and changed legal explanation even when their new hashes are supplied", async () => {
  const f = await fixture();
  const privateEdit = structuredClone(f.snapshot);
  privateEdit.state.data.questions[0].qa.notes.push("TEST_ONLY personal edit");
  await expect(
    prepareCorrection(privateEdit, f.plan, f.questions, f.bundle),
  ).rejects.toThrow(/개인 문항/);
  const questions = structuredClone(f.questions),
    plan = structuredClone(f.plan);
  questions.packages[0].questions[0].qa.notes.push("TEST_ONLY promotion");
  plan.questions[0].after = await correctionHash(
    questions.packages[0].questions[0],
  );
  plan.packages[0].after = await correctionHash(questions.packages[0]);
  await expect(
    prepareCorrection(f.snapshot, plan, questions, f.bundle),
  ).rejects.toThrow(/승격/);
  const pending = structuredClone(f.snapshot);
  pending.state.sessions = [];
  pending.state.attempts = [];
  pending.state.marks = {};
  pending.state.data.questions[0].qa.textStatus = "pending";
  const promotion = structuredClone(f.plan);
  promotion.questions[0].before = await correctionHash(
    pending.state.data.questions[0],
  );
  promotion.packages[0].before = await correctionHash(
    pending.state.data.packages[0],
  );
  await expect(
    prepareCorrection(pending, promotion, f.questions, f.bundle),
  ).rejects.toThrow(/승격/);
  const bundle = structuredClone(f.bundle),
    lp = structuredClone(f.plan);
  bundle.legacy[1].explanations[0].explanation += " CHANGED";
  lp.libraries.find((p) => p.id === bundle.legacy[1].packageId)!.sha256 =
    await correctionHash(bundle.legacy[1]);
  await expect(
    prepareCorrection(f.snapshot, lp, f.questions, bundle),
  ).rejects.toThrow(/해설 문장/);
});
it("keeps old bank and marker on failed bank write, safely retries after append, and stops account switches", async () => {
  const f = await fixture(),
    c = await channel(f),
    { store, repository } = await stores(f.snapshot),
    options = {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    };
  vi.spyOn(store, "write").mockRejectedValueOnce(
    Error("TEST_ONLY disk failure"),
  );
  await expect(
    syncSharedCorrection(owner, auth, config, store, () => true, options),
  ).rejects.toThrow(/disk failure/);
  expect((await store.read(owner)).state).toEqual(f.snapshot.state);
  expect(
    (await store.read(owner)).meta.sharedCorrectionRelease,
  ).toBeUndefined();
  expect((await repository.read(owner)).bundle.legacy).toHaveLength(2);
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, options),
  ).toBe(true);
  await expect(
    syncSharedCorrection(owner, auth, config, store, () => false, options),
  ).rejects.toThrow(/계정 변경/);
  await expect(
    syncSharedCorrection("OTHER", auth, config, store, () => true, options),
  ).rejects.toThrow(/계정 불일치/);
});
it.each(["existing", "separate"] as const)(
  "runs CloudController on the %s channel and drains the corrective bank event",
  async (mode) => {
    const f = await fixture(),
      c = await channel(f, auth, mode),
      { store, repository } = await stores(f.snapshot);
    vi.stubGlobal("navigator", { onLine: true });
    await store.setValue("sync:auth:" + config.url, auth);
    const transport = new SupabaseTransport(config, vi.fn());
    let event: any = null,
      pushed = false;
    vi.spyOn(transport, "pull").mockImplementation(async (cursor) => ({
      events: pushed && cursor < 1 ? [{ seq: 1, bankVersion: 1, event }] : [],
      cursor: pushed ? 1 : 0,
      bankVersion: pushed ? 1 : 0,
      clock: { offsetMs: 0, uncertaintyMs: 10 },
    }));
    vi.spyOn(transport, "upload").mockImplementation(async (value) => {
      event = value;
      return {} as any;
    });
    vi.spyOn(transport, "push").mockImplementation(async () => {
      pushed = true;
      return { seq: 1, bankVersion: 1 } as any;
    });
    const controller = new CloudController(
      store,
      transport,
      { kind: "none" },
      {
        channel: mode,
        source: c.source,
        repository,
        approved: [c.releaseId],
      },
    );
    controller.setEnabled(false);
    await controller.init({ VITE_SHARED_LIBRARY_ENABLED: "true" });
    controller.setEnabled(true);
    try {
      await controller.sync();
      expect(controller.snapshot().error).toBe("");
      const saved = await store.read(owner);
      expect(saved.meta.sharedCorrectionRelease).toBe(c.releaseId);
      expect(saved.meta.outbox).toHaveLength(0);
      expect(saved.state.attempts).toEqual(f.snapshot.state.attempts);
      expect(saved.state.data.questions).toEqual(f.after.questions);
    } finally {
      controller.setEnabled(false);
    }
  },
);
it("blocks corrupt transfers and conflicting personal explanation packages without changing the bank", async () => {
  const f = await fixture(),
    c = await channel(f),
    { store, repository } = await stores(f.snapshot);
  const corrupt = new SharedLibrary(config, auth, async (input, init) =>
    String(input).includes("plan.json.gz")
      ? new Response("CORRUPT")
      : c.fetcher(input, init),
  );
  await expect(
    syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: corrupt,
      repository,
      approved: [c.releaseId],
    }),
  ).rejects.toThrow(/손상/);
  expect((await store.read(owner)).state).toEqual(f.snapshot.state);
  const personal = structuredClone(f.f.legacy);
  personal.packageVersion++;
  personal.explanations[0].explanation += " TEST_ONLY personal";
  await repository.merge(owner, { legacy: [personal], instructor: [] });
  await expect(
    syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    }),
  ).rejects.toThrow(/개인 해설/);
  expect(
    (await store.read(owner)).meta.sharedCorrectionRelease,
  ).toBeUndefined();
  expect((await repository.read(owner)).bundle.legacy[0]).toEqual(personal);
});
it("preserves removed question definitions, package tombstones and historical responses", async () => {
  const f = await fixture(),
    removed = structuredClone(f.snapshot),
    q = removed.state.data.questions[0];
  q.lifecycle = "retired";
  q.revision++;
  removed.state.removedQuestionIds = [q.id];
  removed.state.data.packages = [];
  removed.meta.projection.packageTombstones = [f.f.source.packageId];
  removed.meta.projection.questionTombstones = [q.id];
  const result = await prepareCorrection(
    removed,
    f.plan,
    f.questions,
    f.bundle,
  );
  expect(result.state.data.packages).toEqual([]);
  expect(result.state.data.questions[0]).toEqual(q);
  expect(result.state.removedQuestionIds).toEqual([q.id]);
  expect(result.state.attempts).toEqual(removed.state.attempts);
  expect(result.state.sessions).toEqual(removed.state.sessions);
});
it("does not append a library or commit a bank after the account changes during download", async () => {
  const f = await fixture(),
    c = await channel(f),
    { store, repository } = await stores(f.snapshot);
  let current = true;
  const get = c.source.getCorrectionPart.bind(c.source);
  vi.spyOn(c.source, "getCorrectionPart").mockImplementation(
    async (...args) => {
      const value = await get(...args);
      current = false;
      return value;
    },
  );
  await expect(
    syncSharedCorrection(owner, auth, config, store, () => current, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    }),
  ).rejects.toThrow(/계정 변경/);
  expect((await store.read(owner)).state).toEqual(f.snapshot.state);
  expect((await repository.read(owner)).bundle).toEqual({
    legacy: [],
    instructor: [],
  });
});
it("defers active sessions and pending banks and refuses a late older approved release", async () => {
  const f = await fixture(),
    c = await channel(f),
    { store, repository } = await stores(f.snapshot);
  const pending = emptySyncLocal();
  pending.outbox = [{ kind: "bank" } as any];
  await store.setValue(syncMetaKey(owner), pending);
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    }),
  ).toBe(false);
  const latest = "f".repeat(64);
  await store.setValue(syncMetaKey(owner), {
    ...emptySyncLocal(),
    sharedCorrectionRelease: latest,
  });
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId, latest],
    }),
  ).toBe(false);
  const active = structuredClone(f.snapshot.state);
  startSession(active, "real", defaultSelection, "study");
  await store.setValue(accountStateKey(owner), {
    generation: 1,
    state: active,
  });
  await store.setValue(syncMetaKey(owner), emptySyncLocal());
  expect(
    await syncSharedCorrection(owner, auth, config, store, () => true, {
      channel: "separate" as const,
      source: c.source,
      repository,
      approved: [c.releaseId],
    }),
  ).toBe(false);
  expect(c.fetcher).not.toHaveBeenCalled();
});
it("keeps two synthetic accounts isolated across two CloudController devices each, including bank-before-library delivery", async () => {
  const f = await fixture();
  vi.stubGlobal("navigator", { onLine: true });
  const result: any[] = [];
  for (const index of [0, 1]) {
    const accountAuth = {
        ...auth,
        access_token: `TEST_ONLY_account_${index}`,
        user: { id: index ? "22222222-2222-4222-8222-222222222222" : uid },
      },
      account = config.url + "|" + accountAuth.user.id;
    const c = await channel(f, accountAuth),
      history: any[] = [];
    for (const device of [0, 1]) {
      const snapshot = structuredClone(f.snapshot);
      if (index) {
        snapshot.state.attempts = [];
        snapshot.state.sessions = [];
        snapshot.state.marks = {};
      }
      const { store, repository } = await stores(snapshot, account);
      await store.setValue("sync:auth:" + config.url, accountAuth);
      const transport = new SupabaseTransport(config, vi.fn());
      let uploading: any;
      vi.spyOn(transport, "pull").mockImplementation(async (cursor) => ({
        events: history.filter((e) => e.seq > cursor),
        cursor: history.length,
        bankVersion: history.length,
        clock: { offsetMs: 0, uncertaintyMs: 10 },
      }));
      vi.spyOn(transport, "upload").mockImplementation(async (e) => {
        uploading = e;
        return {} as any;
      });
      vi.spyOn(transport, "push").mockImplementation(async () => {
        const seq = history.length + 1;
        history.push({ event: uploading, seq, bankVersion: seq });
        return { seq, bankVersion: seq } as any;
      });
      const controller = new CloudController(
        store,
        transport,
        { kind: "none" },
        {
          channel: "separate" as const,
          source: c.source,
          repository,
          approved: [c.releaseId],
        },
      );
      controller.setEnabled(false);
      await controller.init({ VITE_SHARED_LIBRARY_ENABLED: "true" });
      controller.setEnabled(true);
      try {
        await controller.sync();
        expect(controller.snapshot().error).toBe("");
        const saved = await store.read(account);
        expect(saved.meta.sharedCorrectionRelease).toBe(c.releaseId);
        expect(saved.state.attempts).toEqual(snapshot.state.attempts);
        expect(saved.state.data.questions).toEqual(f.after.questions);
        expect((await repository.read(account)).bundle.legacy).toHaveLength(2);
        result.push({ index, device, attempts: saved.state.attempts.length });
      } finally {
        controller.setEnabled(false);
      }
    }
    expect(history).toHaveLength(1);
  }
  expect(result.map((r) => r.attempts)).toEqual([1, 1, 0, 0]);
}, 15000);
