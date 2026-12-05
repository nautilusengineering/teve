import { z } from "zod";
export type RuntimeSessionAuthenticator = "http-basic" | "jwt-hmac" | "jwt-ecdsa" | "oidc";
export type RuntimeSessionPrincipalType = "service" | "user" | "runtime" | "unknown";
export type RuntimeSessionAuthAttributes = Readonly<Record<string, string | readonly string[]>>;
export type RuntimeSessionAuthContext = z.infer<typeof runtimeSessionAuthContextSchema>;
declare const runtimeSessionAuthContextSchema: z.ZodObject<{
    attributes: z.ZodReadonly<z.ZodRecord<z.ZodString, z.ZodUnion<readonly [z.ZodString, z.ZodReadonly<z.ZodArray<z.ZodString>>]>>>;
    authenticator: z.ZodEnum<{
        "http-basic": "http-basic";
        "jwt-ecdsa": "jwt-ecdsa";
        "jwt-hmac": "jwt-hmac";
        oidc: "oidc";
    }>;
    issuer: z.ZodOptional<z.ZodString>;
    principalId: z.ZodString;
    principalType: z.ZodEnum<{
        runtime: "runtime";
        service: "service";
        unknown: "unknown";
        user: "user";
    }>;
    subject: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
export {};
