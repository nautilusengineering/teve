// Copied from vercel/eve@5f2d01710af1, packages/eve-git/extension/skills/pr.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineDynamic, defineSkill } from "@nautilusengineering/teve/skills";
import extension from "../extension.js";
import { prSkillDescription, prSkillMarkdown } from "../lib/github-guidance.js";
export default defineDynamic(() => {
    const github = extension.config.github !== undefined;
    return defineSkill({
        description: prSkillDescription(github),
        content: prSkillMarkdown(github),
    });
});
