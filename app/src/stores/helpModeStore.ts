import { makeAutoObservable } from 'mobx';

class HelpModeStore {
  enabled = false;
  readonly hoverDelayMs = 300;

  constructor() {
    makeAutoObservable(this);
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
  }

  toggle() {
    this.enabled = !this.enabled;
  }
}

export const helpModeStore = new HelpModeStore();
export const useHelpModeStore = () => helpModeStore;

