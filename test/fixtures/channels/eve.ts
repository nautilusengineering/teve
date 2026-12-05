import { httpBasic } from "@nautilusengineering/teve/channels/auth";
import { eveChannel } from "@nautilusengineering/teve/channels/eve";

export default eveChannel({ auth: httpBasic({ username: "caller", password: "secret" }) });
