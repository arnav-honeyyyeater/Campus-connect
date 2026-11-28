export interface Profile {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  studyTags: string[];
  avatarUrl?: string | null;
}

export interface Post {
  id: string;
  kind: "post" | "study_card";
  author: Profile;
  text: string | null;
  imageUrl: string | null;
  createdAt: string;
  istDate: string | null;
  studySeconds: number | null;
  studySessionCount?: number | null;
  studyLabel?: string | null;
  heartCount: number;
  commentCount: number;
  hearted: boolean;
}

export interface Comment {
  id: string;
  author: Profile;
  text: string;
  createdAt: string;
}

export type StudyMode = "25/5" | "50/10";

export interface StudySession {
  id: string;
  mode: StudyMode;
  topic: string | null;
  phase: "focus" | "break";
  status: "running" | "paused";
  deadlineAt: string | null;
  remainingMs: number | null;
  revision: number;
}

export interface StudyState {
  session: StudySession | null;
  todaySeconds: number;
  istDate: string;
  serverNow: string;
}

export interface Note {
  id: string;
  author: Profile;
  text: string | null;
  todaySeconds: number;
  hasNote: boolean;
  expiresAt: string | null;
  createdAt: string | null;
}

export interface Discovery {
  profile: Profile;
  live: { topic: string | null; deadlineAt: string; mode: StudyMode } | null;
}
