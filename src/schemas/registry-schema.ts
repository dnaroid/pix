/** Editor schema for Registry synchronization provenance, not Registry configuration. */
import { Type } from "typebox";

const Artifact = Type.Union(["tasks", "plans", "workspace"].map((value) => Type.Literal(value)));
const Origin = {
	remote: Type.String({ description: "Registry Git remote." }),
	branch: Type.String(),
	revision: Type.String({ description: "Last synchronized Git revision." }),
	hash: Type.String({ description: "Last synchronized content hash." }),
};

const ResourceKind = Type.Union([Type.Literal("skill"), Type.Literal("agent")]);
const Scope = Type.Union([Type.Literal("global"), Type.Literal("project")]);
const Link = Type.Object({
	type: ResourceKind,
	name: Type.String(),
	scope: Scope,
	projectKey: Type.Optional(Type.String()),
	target: Type.String({ description: "Library-relative target derived from scope, project key and name." }),
	companion: Type.Optional(Type.Boolean({ description: "Agent companion directory is linked separately." })),
});

export const RegistryProvenanceSchema = Type.Object({
	$schema: Type.Optional(Type.String({ description: "JSON Schema URL for editor validation and autocomplete." })),
	version: Type.Union([Type.Literal(1), Type.Literal(2)], { description: "2 exactly when the manifest records library links." }),
	links: Type.Optional(Type.Record(Type.String(), Link, { description: "Project symlinks into the shared Registry library." })),
	pending: Type.Optional(Type.Object({
		id: Type.String(),
		op: Type.Union([Type.Literal("link"), Type.Literal("unlink")]),
		key: Type.String(),
		entry: Link,
	}, { description: "Recovery journal of an unfinished link transaction." })),
	resources: Type.Record(Type.String(), Type.Object({
		type: ResourceKind,
		name: Type.String(),
		...Origin,
		publicationScope: Type.Optional(Scope),
		projectKey: Type.Optional(Type.String()),
	})),
	projectResources: Type.Optional(Type.Object(Object.fromEntries(
		["tasks", "plans", "workspace"].map((key) => [key, Type.Optional(Type.Object({
			artifact: Artifact,
			projectKey: Type.String(),
			...Origin,
		}))]),
	))),
}, {
	$id: "https://unpkg.com/pi-ui-extend/schemas/registry.json",
	$schema: "https://json-schema.org/draft-07/schema#",
	title: "Pix Registry Provenance",
	description: "Synchronization provenance in .pi/registry.jsonc. Managed by Registry operations; remote configuration lives in pi-tools-suite.jsonc.",
	additionalProperties: true,
});
