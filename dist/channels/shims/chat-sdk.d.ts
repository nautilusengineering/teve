export declare const chatSdkInstrumentation: {
    metadata(state: {
        thread?: {
            adapterName?: string;
            channelId?: string;
            isDM?: boolean;
            id?: string;
        } | null;
    }): {
        adapterName: string | null;
        channelId: string | null;
        isDM: boolean | null;
        threadId: string | null;
    };
};
export declare function recordChannelDeliveryFailure(_code: string, _errorId?: string): void;
