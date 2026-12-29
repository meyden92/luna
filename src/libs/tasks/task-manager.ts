import { parseCronExpression } from 'cron-schedule';
import { TimerBasedCronScheduler as scheduler } from 'cron-schedule/schedulers/timer-based.js';
import { waitFor } from '@/libs/abort';
import { createLogger, withLogContext } from '@/libs/logger';
import { shutdownSignal, trackWork } from '@/libs/shutdown';
import type { DatabaseTask, TaskExecutionContext, TaskExecutionResult, TaskWithStatus, TriggerType } from '@/types/tasks';
import { DatabaseTaskLoader } from './db-loader';
import { TaskExecutionService } from './execution-service';
import { getTaskFunction } from './task-functions';

const log = createLogger('tasks');

declare global {
  var taskManager: TaskManager;
}

interface ScheduledTask {
  taskId: string;
  name: string;
  intervalId: ReturnType<typeof scheduler.setInterval> | null;
  isRunning: boolean;
  cron: ReturnType<typeof parseCronExpression>;
}

const RETRY_BASE_DELAY_MS = 1000;
const RETRY_MAX_DELAY_MS = 60_000;

export class TaskManager {
  private scheduledTasks = new Map<string, ScheduledTask>();
  private runningTaskIds = new Set<string>();

  private constructor() {
    shutdownSignal.addEventListener('abort', () => this.disarmScheduledTaskTimers(), { once: true });
  }

  public static getInstance(): TaskManager {
    if (!global.taskManager) {
      global.taskManager = new TaskManager();
    }
    return global.taskManager;
  }

  public async initialize(): Promise<void> {
    try {
      const tasks = await DatabaseTaskLoader.loadEnabledTasks();
      log.info('Scheduling the enabled Tasks', { count: tasks.length });

      for (const task of tasks) {
        await this.scheduleTask(task);
      }

      await DatabaseTaskLoader.updateAllNextExecutionTimes();
    } catch (error) {
      log.error('Scheduling the Tasks failed', { error });
      throw error;
    }
  }

  private async scheduleTask(task: DatabaseTask): Promise<void> {
    if (shutdownSignal.aborted) {
      log.info('Not scheduling a Task during shutdown', { task: task.name });
      return;
    }

    if (this.scheduledTasks.has(task.id)) {
      log.info('Task is already scheduled', { task: task.name });
      return;
    }

    const taskFunction = getTaskFunction(task.taskFunction);
    if (!taskFunction) {
      log.error('Not scheduling a Task with an unknown function', { task: task.name, taskFunction: task.taskFunction });
      return;
    }

    try {
      const cron = parseCronExpression(task.cronExpression);

      const scheduledTask: ScheduledTask = {
        taskId: task.id,
        name: task.name,
        intervalId: null,
        isRunning: false,
        cron,
      };

      scheduledTask.intervalId = scheduler.setInterval(cron, async () => {
        if (shutdownSignal.aborted || this.isTaskRunning(task.id)) {
          return;
        }

        await trackWork(withLogContext({ task: task.name }, () => this.executeScheduledTask(task.id)));
      });

      this.scheduledTasks.set(task.id, scheduledTask);

      log.info('Scheduled a Task', { task: task.name, cronExpression: task.cronExpression, next: cron.getNextDate() });
    } catch (error) {
      log.error('Scheduling a Task failed', { task: task.name, error });
    }
  }

  private async executeScheduledTask(taskId: string): Promise<void> {
    const scheduledTask = this.scheduledTasks.get(taskId);
    if (!scheduledTask) {
      log.error('Scheduled Task not found', { taskId });
      return;
    }

    if (shutdownSignal.aborted || this.isTaskRunning(taskId)) {
      return;
    }

    this.markTaskRunning(taskId);

    try {
      const task = await DatabaseTaskLoader.loadTask(taskId);
      if (!task) {
        log.error('Task not found in the database', { taskId });
        return;
      }

      if (shutdownSignal.aborted) {
        return;
      }

      if (!task.enabled) {
        log.info('Unscheduling a disabled Task', { task: task.name });
        this.unscheduleTask(taskId);
        return;
      }

      const context: TaskExecutionContext = {
        taskId: task.id,
        executionId: '', // Will be set by execution service
        args: task.args ? (Array.isArray(task.args) ? task.args : [task.args]) : [],
        timeout: task.timeout || undefined,
        triggeredBy: 'schedule',
      };

      await this.executeLoadedTask(task, context);
    } catch (error) {
      log.error('Executing a scheduled Task failed', { task: scheduledTask.name, error });
    } finally {
      this.unmarkTaskRunning(taskId);
    }
  }

  public async startTask(taskId: string): Promise<void> {
    const task = await DatabaseTaskLoader.loadTask(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    if (!task.enabled) {
      throw new Error(`Task '${task.name}' is disabled`);
    }

    if (this.scheduledTasks.has(taskId)) {
      log.info('Task is already scheduled', { task: task.name });
      return;
    }

    await this.scheduleTask(task);
  }

  public stopTask(taskId: string): void {
    this.unscheduleTask(taskId);
  }

  private unscheduleTask(taskId: string): void {
    const scheduledTask = this.scheduledTasks.get(taskId);
    if (!scheduledTask) {
      return;
    }

    if (scheduledTask.intervalId) {
      scheduler.clearTimeoutOrInterval(scheduledTask.intervalId);
    }

    this.scheduledTasks.delete(taskId);
    log.info('Unscheduled a Task', { task: scheduledTask.name });
  }

  public async executeTaskNow(taskId: string, executedBy?: string): Promise<any> {
    const result = await trackWork(this.executeTaskForTrigger(taskId, executedBy ? 'manual' : 'api', executedBy));
    return result.result;
  }

  private async executeTaskForTrigger(taskId: string, triggeredBy: TriggerType, executedBy?: string): Promise<TaskExecutionResult> {
    if (shutdownSignal.aborted) {
      throw new Error('Task manager is shutting down');
    }

    if (this.isTaskRunning(taskId)) {
      throw new Error(`Task ${taskId} is already running`);
    }

    this.markTaskRunning(taskId);

    try {
      const task = await DatabaseTaskLoader.loadTask(taskId);
      if (!task) {
        throw new Error(`Task ${taskId} not found`);
      }

      if (shutdownSignal.aborted) {
        throw new Error('Task manager is shutting down');
      }

      const context: TaskExecutionContext = {
        taskId: task.id,
        executionId: '', // Will be set by execution service
        args: task.args ? (Array.isArray(task.args) ? task.args : [task.args]) : [],
        timeout: task.timeout || undefined,
        triggeredBy,
        executedBy,
      };

      return await this.executeLoadedTask(task, context);
    } finally {
      this.unmarkTaskRunning(taskId);
    }
  }

  public async enableTask(taskId: string): Promise<void> {
    const task = await DatabaseTaskLoader.loadTask(taskId);
    if (task?.enabled && !this.scheduledTasks.has(taskId)) {
      await this.scheduleTask(task);
    }
  }

  public async disableTask(taskId: string): Promise<void> {
    this.unscheduleTask(taskId);
  }

  /**
   * Reload tasks from database (useful after configuration changes)
   */
  public async reloadTasks(): Promise<void> {
    this.stopAllTasks();
    await this.initialize();
  }

  public async getTaskStatus(taskId: string): Promise<TaskWithStatus | null> {
    const task = await DatabaseTaskLoader.loadTask(taskId);
    if (!task) {
      return null;
    }

    const { isRunning, isScheduled } = this.getRuntimeFlags(taskId);

    return DatabaseTaskLoader.convertToTaskWithStatus(task, isRunning, isScheduled);
  }

  public getRuntimeFlags(taskId: string): { isRunning: boolean; isScheduled: boolean } {
    const scheduledTask = this.scheduledTasks.get(taskId);
    return {
      isRunning: this.isTaskRunning(taskId),
      isScheduled: !!scheduledTask?.intervalId,
    };
  }

  public async getAllTasksStatus(): Promise<TaskWithStatus[]> {
    const tasks = await DatabaseTaskLoader.loadAllTasks();

    return tasks.map((task) => {
      const { isRunning, isScheduled } = this.getRuntimeFlags(task.id);

      return DatabaseTaskLoader.convertToTaskWithStatus(task, isRunning, isScheduled);
    });
  }

  public stopAllTasks(): void {
    this.disarmScheduledTaskTimers();
    this.scheduledTasks.clear();
  }

  private disarmScheduledTaskTimers(): void {
    for (const [_taskId, scheduledTask] of this.scheduledTasks) {
      if (scheduledTask.intervalId) {
        scheduler.clearTimeoutOrInterval(scheduledTask.intervalId);
        scheduledTask.intervalId = null;
      }
    }
  }

  private async executeLoadedTask(task: DatabaseTask, context: TaskExecutionContext): Promise<TaskExecutionResult> {
    let currentTask = task;
    let currentContext = context;

    while (true) {
      const result = await TaskExecutionService.executeTask(currentTask, currentContext);

      if (result.success) {
        await TaskExecutionService.resetRetryCount(currentTask.id);
        return result;
      }

      if (!result.shouldRetry || shutdownSignal.aborted) {
        if (!result.shouldRetry && currentTask.maxRetries > 0 && currentTask.retryCount >= currentTask.maxRetries) {
          await TaskExecutionService.resetRetryCount(currentTask.id);
        }
        return result;
      }

      const retryDelay = Math.min(2 ** currentTask.retryCount * RETRY_BASE_DELAY_MS, RETRY_MAX_DELAY_MS);
      log.info('Retrying a Task', { task: currentTask.name, delayMs: retryDelay });
      // A shutdown ends the wait early; the check below then gives the retry up.
      await waitFor(retryDelay, shutdownSignal).catch(() => undefined);

      if (shutdownSignal.aborted) {
        return result;
      }

      const reloadedTask = await DatabaseTaskLoader.loadTask(currentTask.id);
      if (!reloadedTask?.enabled) {
        return result;
      }

      currentTask = reloadedTask;
      currentContext = { ...context, triggeredBy: 'retry' };
    }
  }

  private markTaskRunning(taskId: string): void {
    this.runningTaskIds.add(taskId);

    const scheduledTask = this.scheduledTasks.get(taskId);
    if (scheduledTask) {
      scheduledTask.isRunning = true;
    }
  }

  private unmarkTaskRunning(taskId: string): void {
    this.runningTaskIds.delete(taskId);

    const scheduledTask = this.scheduledTasks.get(taskId);
    if (scheduledTask) {
      scheduledTask.isRunning = false;
    }
  }

  private isTaskRunning(taskId: string): boolean {
    return this.runningTaskIds.has(taskId);
  }

  public getRunningTaskCount(): number {
    return this.runningTaskIds.size;
  }

  public getScheduledTaskCount(): number {
    return Array.from(this.scheduledTasks.values()).filter((task) => task.intervalId !== null).length;
  }
}
