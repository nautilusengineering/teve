export const chatSdkInstrumentation = {
    metadata(state) {
        return {
            adapterName: state.thread?.adapterName ?? null,
            channelId: state.thread?.channelId ?? null,
            isDM: state.thread?.isDM ?? null,
            threadId: state.thread?.id ?? null,
        };
    },
};
export function recordChannelDeliveryFailure(_code, _errorId) { }
