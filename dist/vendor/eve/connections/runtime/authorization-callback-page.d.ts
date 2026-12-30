declare const PAGES: {
    readonly received: {
        readonly title: "Sign-in response received";
        readonly message: "Return to your app to check whether sign-in succeeded. You can close this tab.";
        readonly svg: '<circle cx="8" cy="8" r="7.25" stroke="currentColor" stroke-width="1.5" /><path d="M8 7v4" stroke="currentColor" stroke-width="1.5" /><circle cx="8" cy="4.5" r="0.75" fill="currentColor" />';
    };
    readonly failed: {
        readonly title: "Authorization not completed";
        readonly message: "You can close this tab and return to your app.";
        readonly svg: '<path fill="currentColor" fill-rule="evenodd" d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0M8 6.94l2.47-2.47 1.06 1.06L9.06 8l2.47 2.47-1.06 1.06L8 9.06l-2.47 2.47-1.06-1.06L6.94 8 4.47 5.53l1.06-1.06z" clip-rule="evenodd" />';
    };
};
export declare function buildAuthorizationCallbackPage(outcome: keyof typeof PAGES): Response;
export {};
