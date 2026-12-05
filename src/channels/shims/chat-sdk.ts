export const chatSdkInstrumentation = {
  metadata(state: { thread?: { adapterName?: string; channelId?: string; isDM?: boolean; id?: string } | null }) {
    return {
      adapterName: state.thread?.adapterName ?? null,
      channelId: state.thread?.channelId ?? null,
      isDM: state.thread?.isDM ?? null,
      threadId: state.thread?.id ?? null,
    };
  },
};

export function recordChannelDeliveryFailure(_code: string, _errorId?: string): void {}
