import { a2aChannel } from "@nautilusengineering/teve/channels/a2a";
import { withAuthChallenges } from "@nautilusengineering/teve/channels/auth";

export default a2aChannel({
  auth: withAuthChallenges(
    (request: Request) => {
      const caller = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (caller === undefined) return null;
      return { attributes: {}, authenticator: "test", principalId: caller, principalType: "user" };
    },
    [{ scheme: "Bearer" }]
  ),
  card: { description: "Asks before it acts." },
});
