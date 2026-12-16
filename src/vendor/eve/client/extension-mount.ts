// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/extension-mount.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";

export const mountIdSchema = z.string().min(1);
