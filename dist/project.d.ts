export interface AgentLocation {
    name: string;
    dir: string;
}
export interface Project {
    root: string;
    agents: AgentLocation[];
}
export declare function findProject(root: string): Project;
