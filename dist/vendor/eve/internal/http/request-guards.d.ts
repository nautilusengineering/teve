export type PlainHttpPolicy = "loopback" | "forwarded-https" | "allow";
export declare function validateHttpEndpointRequest(request: Request, protocol: string, plainHttp?: PlainHttpPolicy): Response | undefined;
export declare function validateHttpMetadataRequest(request: Request, protocol: string, plainHttp?: PlainHttpPolicy): Response | undefined;
export declare function clientUrl(request: Request, plainHttp?: PlainHttpPolicy): URL;
