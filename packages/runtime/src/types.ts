export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  captain?: string;
  members: string[];
  provider: string;
  model: string;
  skills: string[];
  preset: string;
}
