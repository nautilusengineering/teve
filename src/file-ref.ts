export const FILE_REF_PROTOCOL = "teve-file:";

export interface ChannelFile {
  agent: string;
  channel: string;
  url: string;
}

/** The URL of a file that only a channel can read, for a file of a message. */
export const channelFileUrl = (file: ChannelFile): string =>
  `${FILE_REF_PROTOCOL}?p=${Buffer.from(JSON.stringify(file)).toString("base64url")}`;
