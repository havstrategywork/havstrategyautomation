import type { ParsedCreatorQuery, QuerySort } from "./creatorQuery";
import type { ChatContext, ChatIntent, FilterChip } from "./chatEngine";

export type ChatCreatorResult = {
  id: string;
  name: string;
  igHandle?: string;
  followers: number;
  tier: string;
  engagementRate?: number;
  location?: string;
  niches: string[];
  status: string;
  email?: string;
  quotedRate?: string;
  agreedRate?: string;
  score: number | null;
  relevance: number;
  matchedIn: string[];
};

export type ChatClientResult = {
  id: string;
  name: string;
  niches: string[];
  locations: string[];
  minFollowers: number;
  maxFollowers: number;
  maxRate?: string;
  priority?: string;
  notes?: string;
};

export type ChatBriefResult = {
  id: string;
  client: string;
  status: string;
  products: string[];
  shortlistCount: number;
  updatedAt: string;
};

export type ChatAttentionItem = {
  kind: "paused" | "brief" | "escalated";
  title: string;
  detail: string;
  href: string;
};

export type ChatMetricItem = {
  label: string;
  value: string;
  sub?: string;
  tone?: "good" | "warn" | "bad" | "info";
};

export type ChatOnboardingResult = {
  id: string;
  company: string;
  name: string;
  email: string;
  services: string[];
  assignedTeamName?: string;
  sheetUrl?: string;
  notionUrl?: string;
  at: string;
};

export type ChatMessageSnapshot = {
  direction: "in" | "out";
  text: string;
  at: string;
};

export type DashboardChatResponse = {
  intent: ChatIntent;
  confidence: "high" | "medium" | "low";
  answer: string;
  note?: string;
  nearMiss?: boolean;
  total?: number;
  corrections?: { from: string; to: string }[];
  chips?: FilterChip[];
  creators?: ChatCreatorResult[];
  clients?: ChatClientResult[];
  briefs?: ChatBriefResult[];
  attention?: ChatAttentionItem[];
  metrics?: ChatMetricItem[];
  submissions?: ChatOnboardingResult[];
  recentMessages?: ChatMessageSnapshot[];
  suggestions?: string[];
  alternatives?: { label: string; query: string }[];
  context: ChatContext;
};
