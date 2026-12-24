import { randomUUID } from "node:crypto";
import { type DataExportRecord, dataExportRecordSchema } from "@first-tree/shared";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { attachments } from "../db/schema/attachments.js";
import { docComments, docDocuments, docVersions } from "../db/schema/index.js";
import { members } from "../db/schema/members.js";
import { organizations } from "../db/schema/organizations.js";
import { resources } from "../db/schema/resources.js";
import { createAgent } from "../services/agents/identity.js";
import { createAttachment } from "../services/attachment.js";
import { docAuthorForAgentUuid } from "../services/document-review/author.js";
import { publishDocument } from "../services/document-review/document.js";
import { buildLegacySkillBundle } from "../services/skill-bundle.js";
import { uuidv7 } from "../uuid.js";
import { createTestAdmin, useTestApp } from "./helpers.js";

type Admin = Awaited<ReturnType<typeof createTestAdmin>>;
type Target = { organizationId: string; memberId: string; humanAgentId: string };
const QUOTA = { maxOrganizationAttachments: 10_000 };

async function createTeam(app: FastifyInstance): Promise<string> {
  const organizationId = uuidv7();
  await app.db
    .insert(organizations)
    .values({ id: organizationId, name: `team-${randomUUID().slice(0, 8)}`, displayName: "Team" });
  return organizationId;
}

async function joinTeam(
  app: FastifyInstance,
  organizationId: string,
  userId: string,
  role: "admin" | "member",
): Promise<Target> {
  const memberId = uuidv7();
  const human = await app.db.transaction(async (tx) => {
    const created = await createAgent(tx as unknown as typeof app.db, {
      name: `human-${randomUUID().slice(0, 8)}`,
      type: "human",
      displayName: "New Me",
      managerId: memberId,
      organizationId,
    });
    await tx.insert(members).values({ id: memberId, userId, organizationId, agentId: created.uuid, role });
    return created;
  });
  return { organizationId, memberId, humanAgentId: human.uuid };
}

async function seedLibrary(app: FastifyInstance) {
  const owner = await createTestAdmin(app);
  const organizationId = await createTeam(app);
  const source = await joinTeam(app, organizationId, owner.userId, "member");
  const teammate = await joinTeam(app, organizationId, (await createTestAdmin(app)).userId, "admin");
  const me = await docAuthorForAgentUuid(app.db, source.humanAgentId);
  const other = { ...(await docAuthorForAgentUuid(app.db, teammate.humanAgentId)), name: "Alice" };

  const doc = await publishDocument(app.db, {
    organizationId,
    slug: "design",
    title: "Design",
    project: "core",
    content: "# One",
    ifChanged: false,
    author: other,
  });
  await publishVersion(app, organizationId, "# Two", me);
  const parentId = uuidv7();
  await app.db.insert(docComments).values({
    id: parentId,
    documentId: doc.id,
    versionNumber: 1,
    authorKind: "human",
    authorId: other.id,
    authorName: other.name,
    body: "Why?",
    anchor: { exact: "One" },
    status: "resolved",
  });
  await app.db.insert(docComments).values({
    id: uuidv7(),
    documentId: doc.id,
    versionNumber: 1,
    parentId,
    authorKind: "human",
    authorId: me.id,
    authorName: me.name,
    body: "Because.",
  });

  const payload = { name: "deploy", description: "Deploy the app", body: "Run it.", metadata: {} };
  const bundle = buildLegacySkillBundle(payload);
  const attachment = await createAttachment(
    app.db,
    { organizationId, mimeType: "application/zip", filename: "deploy.zip", body: bundle, uploadedBy: other.id },
    QUOTA,
  );
  await app.resourcesService.createTeamResource(
    organizationId,
    { type: "skill", defaultEnabled: "recommended", bundleAttachmentId: attachment.id },
    teammate.memberId,
  );
  // A skill from before bundles existed, and a retired one.
  for (const [name, status] of [
    ["legacy", "active"],
    ["gone", "retired"],
  ] as const) {
    await app.db.insert(resources).values({
      id: uuidv7(),
      organizationId,
      type: "skill",
      scope: "team",
      name,
      defaultEnabled: "available",
      status,
      payload: { ...payload, name },
      createdBy: teammate.memberId,
      updatedBy: teammate.memberId,
    });
  }
  return { owner, organizationId, me, bundle };
}

function publishVersion(
  app: FastifyInstance,
  organizationId: string,
  content: string,
  author: Awaited<ReturnType<typeof docAuthorForAgentUuid>>,
) {
  return publishDocument(app.db, { organizationId, slug: "design", content, ifChanged: false, author });
}

async function exportFile(app: FastifyInstance, caller: Admin, orgId: string): Promise<string> {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/orgs/${orgId}/data-transfer/export`,
    headers: { authorization: `Bearer ${caller.accessToken}` },
  });
  expect(res.statusCode).toBe(200);
  return res.body;
}

async function importFile(app: FastifyInstance, caller: Admin, orgId: string, file: string) {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/orgs/${orgId}/data-transfer/import`,
    headers: { authorization: `Bearer ${caller.accessToken}`, "content-type": "application/octet-stream" },
    payload: Buffer.from(file),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

function parseRecords(body: string): DataExportRecord[] {
  return body
    .trimEnd()
    .split("\n")
    .map((line) => dataExportRecordSchema.parse(JSON.parse(line)));
}

async function loadDocument(app: FastifyInstance, organizationId: string) {
  const docs = await app.db.select().from(docDocuments).where(eq(docDocuments.organizationId, organizationId));
  expect(docs).toHaveLength(1);
  const doc = docs[0];
  if (!doc) throw new Error("document missing");
  const versions = await app.db
    .select()
    .from(docVersions)
    .where(eq(docVersions.documentId, doc.id))
    .orderBy(asc(docVersions.number));
  const comments = await app.db.select().from(docComments).where(eq(docComments.documentId, doc.id));
  return { doc, versions, comments };
}

function loadSkills(app: FastifyInstance, organizationId: string) {
  return app.db
    .select()
    .from(resources)
    .where(and(eq(resources.organizationId, organizationId), eq(resources.type, "skill")))
    .orderBy(asc(resources.name));
}

describe("data transfer of documents and skills", () => {
  const getApp = useTestApp();

  it("moves documents and skills to another Team and is safe to repeat", async () => {
    const app = getApp();
    const { owner, organizationId, bundle } = await seedLibrary(app);
    const file = await exportFile(app, owner, organizationId);
    expect(parseRecords(file).at(-1)).toMatchObject({ counts: { documents: 1, skills: 2 } });

    const target = await joinTeam(app, await createTeam(app), owner.userId, "admin");
    const first = await importFile(app, owner, target.organizationId, file);
    expect(first).toMatchObject({
      documents: { created: 1, skipped: 0, disabled: 0 },
      skills: { created: 2, skipped: 0, failed: 0, forbidden: 0 },
    });

    const { doc, versions, comments } = await loadDocument(app, target.organizationId);
    expect(doc).toMatchObject({ slug: "design", title: "Design", project: "core", status: "draft", latestVersion: 2 });
    expect(versions.map((row) => [row.content, row.authorName])).toEqual([
      ["# One", "Alice (imported)"],
      ["# Two", "New Me"],
    ]);
    expect(versions[1]?.authorId).toBe(target.humanAgentId);
    const parent = comments.find((row) => row.parentId === null);
    expect(parent).toMatchObject({ body: "Why?", anchor: { exact: "One" }, status: "resolved" });
    expect(comments.find((row) => row.parentId !== null)).toMatchObject({ body: "Because.", parentId: parent?.id });

    const skills = await loadSkills(app, target.organizationId);
    expect(skills.map((row) => [row.name, row.defaultEnabled, row.status])).toEqual([
      ["deploy", "recommended", "active"],
      ["legacy", "available", "active"],
    ]);
    const [stored] = await app.db
      .select()
      .from(attachments)
      .where(eq(attachments.id, skills[0]?.bundleAttachmentId ?? ""));
    expect(stored?.organizationId).toBe(target.organizationId);
    expect(stored?.data?.equals(bundle)).toBe(true);

    expect(await importFile(app, owner, target.organizationId, file)).toMatchObject({
      documents: { created: 0, skipped: 1 },
      skills: { created: 0, skipped: 2 },
    });
    const again = await loadDocument(app, target.organizationId);
    expect([again.versions.length, again.comments.length]).toEqual([2, 2]);
    expect(await loadSkills(app, target.organizationId)).toHaveLength(2);
  });

  it("adds later versions, but never mixes them with local ones", async () => {
    const app = getApp();
    const { owner, organizationId, me } = await seedLibrary(app);
    const target = await joinTeam(app, await createTeam(app), owner.userId, "admin");
    await importFile(app, owner, target.organizationId, await exportFile(app, owner, organizationId));

    await publishVersion(app, organizationId, "# Three", me);
    await importFile(app, owner, target.organizationId, await exportFile(app, owner, organizationId));
    expect((await loadDocument(app, target.organizationId)).doc.latestVersion).toBe(3);

    await publishVersion(
      app,
      target.organizationId,
      "# Local four",
      await docAuthorForAgentUuid(app.db, target.humanAgentId),
    );
    await publishVersion(app, organizationId, "# Source four", me);
    await publishVersion(app, organizationId, "# Source five", me);
    await importFile(app, owner, target.organizationId, await exportFile(app, owner, organizationId));
    const { versions } = await loadDocument(app, target.organizationId);
    expect(versions.map((row) => row.content)).toEqual(["# One", "# Two", "# Three", "# Local four"]);
  });

  it("completes a document after an interrupted import", async () => {
    const app = getApp();
    const { owner, organizationId } = await seedLibrary(app);
    const target = await joinTeam(app, await createTeam(app), owner.userId, "admin");
    const file = await exportFile(app, owner, organizationId);
    const lines = file.split("\n");
    const cut = lines.findIndex((line) => line.startsWith('{"type":"documentVersion"')) + 1;
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/orgs/${target.organizationId}/data-transfer/import`,
      headers: { authorization: `Bearer ${owner.accessToken}`, "content-type": "application/octet-stream" },
      payload: Buffer.from(lines.slice(0, cut).join("\n")),
    });
    expect(res.statusCode).toBe(400);
    expect((await loadDocument(app, target.organizationId)).doc.latestVersion).toBe(1);

    await importFile(app, owner, target.organizationId, file);
    const { versions, comments } = await loadDocument(app, target.organizationId);
    expect([versions.length, comments.length]).toEqual([2, 2]);
  });

  it("keeps the existing document of a teammate, and lets only admins add skills", async () => {
    const app = getApp();
    const { owner, organizationId } = await seedLibrary(app);
    const file = await exportFile(app, owner, organizationId);
    const targetOrgId = await createTeam(app);
    const target = await joinTeam(app, targetOrgId, owner.userId, "member");
    await publishDocument(app.db, {
      organizationId: targetOrgId,
      slug: "design",
      title: "Ours",
      content: "ours",
      ifChanged: false,
      author: await docAuthorForAgentUuid(app.db, target.humanAgentId),
    });

    expect(await importFile(app, owner, targetOrgId, file)).toMatchObject({
      documents: { created: 0, skipped: 1 },
      skills: { created: 0, forbidden: 2 },
    });
    const { doc, versions, comments } = await loadDocument(app, targetOrgId);
    expect([doc.title, versions.length, comments.length]).toEqual(["Ours", 1, 0]);
    expect(await loadSkills(app, targetOrgId)).toHaveLength(0);
  });

  it("rejects a bad skill bundle without leaving bytes or stopping the import", async () => {
    const app = getApp();
    const { owner, organizationId } = await seedLibrary(app);
    const target = await joinTeam(app, await createTeam(app), owner.userId, "admin");
    const file = parseRecords(await exportFile(app, owner, organizationId))
      .map((record) =>
        record.type === "skill" && record.name === "deploy"
          ? { ...record, bundle: Buffer.from("not a zip").toString("base64") }
          : record,
      )
      .map((record) => `${JSON.stringify(record)}\n`)
      .join("");
    expect(await importFile(app, owner, target.organizationId, file)).toMatchObject({
      skills: { created: 1, skipped: 0, failed: 1 },
    });
    const stored = await app.db
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.organizationId, target.organizationId));
    expect(stored).toHaveLength(1);
  });
});

describe("data transfer with documents off", () => {
  const getApp = useTestApp({ docsEnabled: false });

  it("neither exports nor imports documents", async () => {
    const app = getApp();
    const { owner, organizationId } = await seedLibrary(app);
    const file = await exportFile(app, owner, organizationId);
    expect(file).not.toContain('"type":"document');

    const target = await joinTeam(app, await createTeam(app), owner.userId, "admin");
    const now = new Date().toISOString();
    const author = { kind: "human", id: uuidv7(), name: "Alice" };
    const documentId = uuidv7();
    const crafted = [
      {
        type: "document",
        id: documentId,
        slug: "x",
        title: "X",
        project: null,
        status: "draft",
        createdBy: author,
        createdAt: now,
        updatedAt: now,
      },
      {
        type: "documentVersion",
        id: uuidv7(),
        documentId,
        number: 1,
        content: "x",
        note: null,
        author,
        createdAt: now,
      },
    ]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join("");
    const end = file.lastIndexOf('{"type":"end"');
    const result = await importFile(app, owner, target.organizationId, file.slice(0, end) + crafted + file.slice(end));
    expect(result).toMatchObject({ documents: { created: 0, skipped: 0, disabled: 1 }, skills: { created: 2 } });
    expect(
      await app.db.select().from(docDocuments).where(eq(docDocuments.organizationId, target.organizationId)),
    ).toHaveLength(0);
  });
});
