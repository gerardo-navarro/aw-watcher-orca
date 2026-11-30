export declare class FetchError extends Error {
    response: Response;
    constructor(res: Response);
}
type EventData = {
    [k: string]: string | number | boolean;
};
type JSONPrimitive = string | number | boolean | null;
type JSONValue = JSONPrimitive | JSONObject | JSONArray;
type JSONArray = Array<JSONValue>;
type JSONObject = {
    [member: string]: JSONValue;
};
export interface IEvent {
    id?: number;
    timestamp: Date;
    duration?: number;
    data: EventData;
}
export interface IAppEditorEvent extends IEvent {
    data: EventData & {
        project: string;
        file: string;
        language: string;
    };
}
export interface AWReqOptions {
    controller?: AbortController;
    testing?: boolean;
    baseURL?: string;
    timeout?: number;
}
export interface IBucket {
    id: string;
    name: string;
    type: string;
    client: string;
    hostname: string;
    created: Date;
    last_update?: Date;
    data: Record<string, unknown>;
}
interface IInfo {
    hostname: string;
    version: string;
    testing: boolean;
}
interface GetEventsOptions {
    start?: Date;
    end?: Date;
    limit?: number;
}
export declare class AWClient {
    clientname: string;
    baseURL: string;
    apiURL: string;
    timeout: number;
    testing: boolean;
    controller: AbortController;
    private queryCache;
    private heartbeatQueues;
    constructor(clientname: string, options?: AWReqOptions);
    /** Makes a GET request, assuming the response is JSON and parsing it */
    private _get;
    private _post;
    private _delete;
    getInfo(): Promise<IInfo>;
    abort(msg?: string): Promise<void>;
    private processRawBucket;
    ensureBucket(bucketId: string, type: string, hostname: string): Promise<{
        alreadyExist: boolean;
    }>;
    createBucket(bucketId: string, type: string, hostname: string): Promise<void>;
    deleteBucket(bucketId: string): Promise<void>;
    getBuckets(): Promise<{
        [bucketId: string]: IBucket;
    }>;
    getBucketInfo(bucketId: string): Promise<IBucket>;
    private processRawEvent;
    /** Get a single event by ID */
    getEvent(bucketId: string, eventId: number): Promise<IEvent>;
    /** Get events, with optional date ranges and limit */
    getEvents(bucketId: string, params?: GetEventsOptions): Promise<IEvent[]>;
    /** Count the number of events, with optional date ranges */
    countEvents(bucketId: string, startTime?: Date, endTime?: Date): Promise<number>;
    /** Insert a single event, requires the event to not have an ID assigned */
    insertEvent(bucketId: string, event: IEvent): Promise<void>;
    /** Insert multiple events, requires the events to not have IDs assigned */
    insertEvents(bucketId: string, events: IEvent[]): Promise<void>;
    /** Replace an event, requires the event to have an ID assigned */
    replaceEvent(bucketId: string, event: IEvent): Promise<void>;
    /** Replace multiple events, requires the events to have IDs assigned */
    replaceEvents(bucketId: string, events: IEvent[]): Promise<void>;
    /** Delete an event by ID */
    deleteEvent(bucketId: string, eventId: number): Promise<void>;
    /**
     * @param bucketId The id of the bucket to send the heartbeat to
     * @param pulsetime The maximum amount of time in seconds since the last heartbeat to be merged
     *                  with the previous heartbeat in aw-server
     * @param heartbeat The actual heartbeat event
     */
    heartbeat(bucketId: string, pulsetime: number, heartbeat: IEvent): Promise<void>;
    /**
     * Queries the aw-server for data
     *
     * If cache is enabled, for each {query, timeperiod} it will return cached data if available,
     * if a timeperiod spans the future it will not cache it.
     */
    query(timeperiods: (string | {
        start: Date;
        end: Date;
    })[], query: string[], params?: {
        cache?: boolean;
        cacheEmpty?: boolean;
        verbose?: boolean;
        name?: string;
    }): Promise<any[]>;
    private send_heartbeat;
    /** Start heartbeat queue processing if not currently processing */
    private updateHeartbeatQueue;
    get_settings(): Promise<object>;
    get_setting(key: string): Promise<JSONObject>;
    set_setting(key: string, value: JSONObject): Promise<void>;
}
export {};
