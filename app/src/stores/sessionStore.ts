// app/src/stores/sessionStore.ts
import { makeAutoObservable } from "mobx"

class SessionStore {
  activeNoteId: string | null = null

  constructor() {
    makeAutoObservable(this)
  }

  setActiveNoteId(id: string | null) {
    this.activeNoteId = id
  }

  get isNoteActive() {
    return this.activeNoteId !== null
  }
}

export const sessionStore = new SessionStore()

// Hook for React components
export const useSessionStore = () => sessionStore
