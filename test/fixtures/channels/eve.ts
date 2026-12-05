import { httpBasic } from "teve/channels/auth";
import { eveChannel } from "teve/channels/eve";

export default eveChannel({ auth: httpBasic({ username: "caller", password: "secret" }) });
