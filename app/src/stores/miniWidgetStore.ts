import { makeAutoObservable } from 'mobx';
import { dictationStore } from './dictationStore';

interface MiniWidgetState {
  isVisible: boolean;
  isMinimized: boolean;
  position: { x: number; y: number };
}

class MiniWidgetStore {
  state: MiniWidgetState = {
    isVisible: false,
    isMinimized: false,
    position: { x: 20, y: 20 }
  };

  constructor() {
    makeAutoObservable(this);
  }

  showMiniWidget() {
    this.state.isVisible = true;
    this.state.isMinimized = false;

    // Ensure dictation/STT stack is ready when the widget is opened.
    void dictationStore.onDictationSurfaceOpened();
  }

  hideMiniWidget() {
    this.state.isVisible = false;
    this.state.isMinimized = false;
  }

  minimizeMiniWidget() {
    this.state.isMinimized = true;
  }

  restoreMiniWidget() {
    this.state.isMinimized = false;
  }

  updatePosition(x: number, y: number) {
    this.state.position = { x, y };
  }
}

export const miniWidgetStore = new MiniWidgetStore();
