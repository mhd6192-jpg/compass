"use client";

import { create } from "zustand";
import type { SocialPersonRow, StoredSocial } from "@/lib/socialPeople";

/** Somebody picked for a draw. */
export type PickedPerson = Pick<SocialPersonRow, "name" | "memberId" | "ntrp" | "isGuest">;

/** The social tonight's draw belongs to, with everybody registered for it. */
export interface ChosenSocial {
  id: string;
  name: string;
  roster: PickedPerson[];
}

export interface Handover {
  people: PickedPerson[];
  social: ChosenSocial | null;
}

export interface Directory {
  configured: boolean;
  ready: boolean;
  people: SocialPersonRow[];
  socials: StoredSocial[];
}

/**
 * What the organiser has unlocked, for as long as the page stays open.
 *
 * Memory only, never localStorage. This PIN wipes events and opens the club's
 * membership list, and the same phone is handed to a coach an hour later. Kept
 * here rather than in each panel so that it is typed once an evening instead of
 * once a panel.
 */
interface OrganiserState {
  pin: string;
  setPin: (pin: string) => void;
  directory: Directory | null;
  setDirectory: (directory: Directory | null) => void;
  /** People on their way from the social page to a new draw. */
  handover: Handover | null;
  setHandover: (handover: Handover | null) => void;
}

export const useOrganiserStore = create<OrganiserState>()((set) => ({
  pin: "",
  setPin: (pin) => set({ pin }),
  directory: null,
  setDirectory: (directory) => set({ directory }),
  handover: null,
  setHandover: (handover) => set({ handover }),
}));
