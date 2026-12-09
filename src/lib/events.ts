import { EventEmitter } from "node:events";
import type { TaskEvent } from "@prisma/client";

/**
 * In-process event bus broadcasting persisted TaskEvent records to SSE subscribers.
 */
class TaskEventBus extends EventEmitter {
  emitTaskEvent(event: TaskEvent): void {
    this.emit(`task:${event.taskId}`, event);
    this.emit("task:*", event);
  }

  subscribeToTask(
    taskId: string,
    listener: (event: TaskEvent) => void
  ): () => void {
    const channel = `task:${taskId}`;
    this.on(channel, listener);
    return () => {
      this.off(channel, listener);
    };
  }
}

export const taskEventBus = new TaskEventBus();
