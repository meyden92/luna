import { parseCronExpression } from 'cron-schedule';
import { createTask, deleteTask, getTaskByName, updateTaskDefinition } from '@/db/queries/tasks';
import type { JsonValue } from '@/db/schema/json';
import { createLogger } from '@/libs/logger';
import type { DatabaseTask, TaskFormData } from '@/types/tasks';
import { DatabaseTaskLoader } from './db-loader';
import { TaskExecutionService } from './execution-service';
import { validateTaskFunction } from './task-functions';
import { TaskManager } from './task-manager';

const log = createLogger('tasks');

export class TaskSyncService {
  /**
   * Create a new task in the database
   */
  static async createTask(data: TaskFormData, createdBy?: string | null): Promise<DatabaseTask> {
    // Validate task function
    if (!validateTaskFunction(data.taskFunction)) {
      throw new Error(`Invalid task function: ${data.taskFunction}`);
    }

    // Validate cron expression
    try {
      parseCronExpression(data.cronExpression);
    } catch (_error) {
      throw new Error(`Invalid cron expression: ${data.cronExpression}`);
    }

    // The unique index on `name` is case-sensitive on Postgres where MariaDB's
    // collation made it insensitive, so the clash is detected here rather than
    // left to the constraint (issue #23).
    if (await getTaskByName(data.name)) {
      throw new Error(`Task with name '${data.name}' already exists`);
    }

    // Calculate next execution time
    const cron = parseCronExpression(data.cronExpression);
    const nextExecutionAt = data.enabled ? cron.getNextDate() : null;

    const task = await createTask(
      {
        name: data.name,
        description: data.description,
        cronExpression: data.cronExpression,
        taskFunction: data.taskFunction,
        args: (data.args ?? null) as JsonValue | null,
        enabled: data.enabled ?? true,
        timeout: data.timeout || 120000,
        maxRetries: data.maxRetries ?? 3,
        nextExecutionAt,
        createdBy: createdBy || null,
      },
      createdBy,
    );

    // If enabled, schedule the task in TaskManager
    if (task.enabled) {
      const taskManager = TaskManager.getInstance();
      await taskManager.enableTask(task.id);
    }

    log.info('Created a Task', { task: task.name, taskId: task.id });
    return task;
  }

  /**
   * Update an existing task
   */
  static async updateTask(taskId: string, data: Partial<TaskFormData>, updatedBy?: string | null): Promise<DatabaseTask> {
    const existingTask = await DatabaseTaskLoader.loadTask(taskId);
    if (!existingTask) {
      throw new Error(`Task ${taskId} not found`);
    }

    // Validate task function if provided
    if (data.taskFunction && !validateTaskFunction(data.taskFunction)) {
      throw new Error(`Invalid task function: ${data.taskFunction}`);
    }

    // Validate cron expression if provided
    if (data.cronExpression) {
      try {
        parseCronExpression(data.cronExpression);
      } catch (_error) {
        throw new Error(`Invalid cron expression: ${data.cronExpression}`);
      }
    }

    if (data.name && data.name !== existingTask.name) {
      const clash = await getTaskByName(data.name);
      if (clash && clash.id !== taskId) {
        throw new Error(`Task with name '${data.name}' already exists`);
      }
    }

    const taskManager = TaskManager.getInstance();

    // Calculate next execution time if cron or enabled status changed
    let nextExecutionAt = existingTask.nextExecutionAt;
    const cronExpression = data.cronExpression || existingTask.cronExpression;
    const enabled = data.enabled !== undefined ? data.enabled : existingTask.enabled;

    if (data.cronExpression || (data.enabled !== undefined && data.enabled !== existingTask.enabled)) {
      if (enabled) {
        const cron = parseCronExpression(cronExpression);
        nextExecutionAt = cron.getNextDate();
      } else {
        nextExecutionAt = null;
      }
    }

    const updatedTask = await updateTaskDefinition(
      taskId,
      {
        ...(data.name && { name: data.name }),
        ...(data.description && { description: data.description }),
        ...(data.cronExpression && { cronExpression: data.cronExpression }),
        ...(data.taskFunction && { taskFunction: data.taskFunction }),
        ...(data.args !== undefined && { args: data.args as JsonValue }),
        ...(data.enabled !== undefined && { enabled: data.enabled }),
        ...(data.timeout && { timeout: data.timeout }),
        ...(data.maxRetries !== undefined && { maxRetries: data.maxRetries }),
        nextExecutionAt,
      },
      updatedBy,
    );
    if (!updatedTask) {
      throw new Error(`Task ${taskId} not found`);
    }

    // Update task scheduling based on enabled status
    if (data.enabled !== undefined) {
      if (data.enabled) {
        await taskManager.enableTask(taskId);
      } else {
        await taskManager.disableTask(taskId);
      }
    } else if (data.cronExpression || data.taskFunction) {
      // If cron or function changed, restart the task if it was running
      await taskManager.disableTask(taskId);
      if (updatedTask.enabled) {
        await taskManager.enableTask(taskId);
      }
    }

    log.info('Updated a Task', { task: updatedTask.name, taskId });
    return updatedTask;
  }

  /**
   * Delete a task
   */
  static async deleteTask(taskId: string, deletedBy?: string | null): Promise<void> {
    const taskManager = TaskManager.getInstance();
    // Stop the task if it's running
    await taskManager.disableTask(taskId);

    // Delete from database (executions will be deleted via CASCADE)
    const deleted = await deleteTask(taskId, deletedBy);
    if (!deleted) {
      throw new Error(`Task ${taskId} not found`);
    }

    log.info('Deleted a Task', { task: deleted.name, taskId });
  }

  /**
   * Enable a task
   */
  static async enableTask(taskId: string, enabledBy?: string | null): Promise<DatabaseTask> {
    const existingTask = await DatabaseTaskLoader.loadTask(taskId);
    if (!existingTask) {
      throw new Error(`Task ${taskId} not found`);
    }

    // One audited write rather than two: the flag and the schedule it implies
    // belong to the same decision.
    const cron = parseCronExpression(existingTask.cronExpression);
    const task = await updateTaskDefinition(taskId, { enabled: true, nextExecutionAt: cron.getNextDate() }, enabledBy);
    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    // Schedule in TaskManager
    const taskManager = TaskManager.getInstance();
    await taskManager.enableTask(taskId);

    log.info('Enabled a Task', { task: task.name, taskId });
    return task;
  }

  /**
   * Disable a task
   */
  static async disableTask(taskId: string, disabledBy?: string | null): Promise<DatabaseTask> {
    const task = await updateTaskDefinition(taskId, { enabled: false, nextExecutionAt: null }, disabledBy);
    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    // Unschedule from TaskManager
    const taskManager = TaskManager.getInstance();
    await taskManager.disableTask(taskId);

    log.info('Disabled a Task', { task: task.name, taskId });
    return task;
  }

  /**
   * Manually execute a task
   */
  static async executeTask(taskId: string, executedBy?: string): Promise<any> {
    const taskManager = TaskManager.getInstance();
    return await taskManager.executeTaskNow(taskId, executedBy);
  }

  /**
   * Bulk enable/disable tasks
   */
  static async bulkUpdateTasksEnabled(
    taskIds: string[],
    enabled: boolean,
    updatedBy?: string | null,
  ): Promise<{ updated: number; failed: string[] }> {
    const failed: string[] = [];
    let updated = 0;

    for (const taskId of taskIds) {
      try {
        if (enabled) {
          await TaskSyncService.enableTask(taskId, updatedBy);
        } else {
          await TaskSyncService.disableTask(taskId, updatedBy);
        }
        updated++;
      } catch (error) {
        failed.push(taskId);
        log.error(enabled ? 'Enabling a Task failed' : 'Disabling a Task failed', { taskId, error });
      }
    }

    return { updated, failed };
  }

  /**
   * Bulk delete tasks
   */
  static async bulkDeleteTasks(taskIds: string[], deletedBy?: string | null): Promise<{ deleted: number; failed: string[] }> {
    const failed: string[] = [];
    let deleted = 0;

    for (const taskId of taskIds) {
      try {
        await TaskSyncService.deleteTask(taskId, deletedBy);
        deleted++;
      } catch (error) {
        failed.push(taskId);
        log.error('Deleting a Task failed', { taskId, error });
      }
    }

    return { deleted, failed };
  }

  /**
   * Import tasks from JSON
   */
  static async importTasks(tasks: TaskFormData[], createdBy?: string): Promise<{ imported: number; failed: string[] }> {
    const failed: string[] = [];
    let imported = 0;

    for (const taskData of tasks) {
      try {
        await TaskSyncService.createTask(taskData, createdBy);
        imported++;
      } catch (error) {
        failed.push(taskData.name);
        log.error('Importing a Task failed', { task: taskData.name, error });
      }
    }

    return { imported, failed };
  }

  /**
   * Export all tasks to JSON
   */
  static async exportTasks(): Promise<TaskFormData[]> {
    const tasks = await DatabaseTaskLoader.loadAllTasks();

    return tasks.map((task) => ({
      name: task.name,
      description: task.description,
      cronExpression: task.cronExpression,
      taskFunction: task.taskFunction,
      args: task.args ? (Array.isArray(task.args) ? task.args : [task.args]) : undefined,
      enabled: task.enabled,
      timeout: task.timeout || undefined,
      maxRetries: task.maxRetries,
    }));
  }

  /**
   * Clean up old execution logs
   */
  static async cleanupExecutionLogs(olderThanDays = 90): Promise<number> {
    return await TaskExecutionService.cleanupOldExecutions(olderThanDays);
  }

  /**
   * Sync TaskManager with current database state
   */
  static async syncWithDatabase(): Promise<void> {
    const taskManager = TaskManager.getInstance();
    await taskManager.reloadTasks();
  }
}
