import { z } from "zod";
import { identified } from "../interactions.js";
import { utf8Length } from "../shared.js";
const principal = z.strictObject({
    authenticator: z.string().min(1),
    principalId: z.string().min(1),
    principalType: z.string().min(1),
    issuer: z.string().min(1).optional(),
    subject: z.string().min(1).optional(),
    attributes: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
});
const assertion = z.strictObject({ current: principal, initiator: principal.optional() });
export async function forwardedPrincipal(value, caller, trust) {
    if (value === undefined)
        return { current: caller };
    if (trust === undefined || !identified(caller)) {
        return Response.json({ ok: false, error: "This caller cannot forward a principal." }, { status: 403 });
    }
    if (utf8Length(JSON.stringify(value)) > 16 * 1024) {
        return Response.json({ ok: false, error: "Forwarded principal metadata exceeds 16 KiB." }, { status: 400 });
    }
    const parsed = assertion.safeParse(value);
    if (!parsed.success)
        return Response.json({ ok: false, error: "Invalid forwardedPrincipal metadata." }, { status: 400 });
    const stamp = (auth) => ({
        ...auth, attributes: { ...auth.attributes, "eve:forwarded-by": caller.principalId },
    });
    const current = stamp(parsed.data.current);
    const initiator = stamp(parsed.data.initiator ?? parsed.data.current);
    try {
        if (await trust(caller, { principal: structuredClone({ current, initiator }) }) === true)
            return { current, initiator };
    }
    catch {
        return Response.json({ ok: false, error: "trustedForwarders handler failed." }, { status: 500 });
    }
    return Response.json({ ok: false, error: "Caller is not authorized to assert a forwarded principal." }, { status: 403 });
}
