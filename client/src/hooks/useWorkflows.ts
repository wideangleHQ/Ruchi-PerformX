'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  assetLifecycleApi, eventPlanApi, experimentsApi, projectPlanningApi,
  type ExperimentFilters, type LifecycleFilters,
} from '@/api/workflows';
import { useToast } from '@/hooks/useToast';

/** What the server said went wrong, in its own words, or the fallback. */
export function apiMessage(error: unknown, fallback = 'Something went wrong') {
  const message = (error as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(message) ? (message[0] ?? fallback) : (message ?? fallback);
}

/**
 * One mutation shape for every workflow action: run it, refresh whatever was
 * cached under `root` (the list and the record together), and put the server's
 * refusal on screen instead of swallowing it.
 */
function useAction<V, R>(root: string | string[], run: (v: V) => Promise<R>, done?: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      for (const key of [root].flat()) void queryClient.invalidateQueries({ queryKey: [key] });
      if (done) toast.success(done);
    },
    onError: (error) => toast.error(apiMessage(error)),
  });
}

// ------------------------------------------------------------ experiments

export const useExperiments = (filters: ExperimentFilters, enabled = true) =>
  useQuery({ queryKey: ['experiments', 'list', filters], queryFn: () => experimentsApi.list(filters), placeholderData: keepPreviousData, enabled });

export const useExperiment = (id: string | null) =>
  useQuery({ queryKey: ['experiments', 'one', id], queryFn: () => experimentsApi.get(id as string), enabled: Boolean(id) });

export const useCreateExperiment = () => useAction('experiments', experimentsApi.create, 'Experiment started');
export const useUpdateExperiment = (id: string) => useAction('experiments', (b: Record<string, string>) => experimentsApi.update(id, b), 'Saved');
export const useMoveStage = (id: string) => useAction('experiments', (v: { stage: Parameters<typeof experimentsApi.moveStage>[1]; note?: string }) => experimentsApi.moveStage(id, v.stage, v.note));
export const useAddExperimentUpdate = (id: string) => useAction('experiments', (note: string) => experimentsApi.addUpdate(id, note), 'Update logged');
export const useSetExperimentMembers = (id: string) => useAction('experiments', (ids: string[]) => experimentsApi.setMembers(id, ids));
export const useSubmitExperiment = (id: string) => useAction('experiments', () => experimentsApi.submit(id), 'Sent for review');
export const useReviewExperiment = (id: string) =>
  useAction('experiments', (v: { action: 'APPROVE' | 'RETURN' | 'REJECT'; comment?: string }) => experimentsApi.review(id, v.action, v.comment), 'Decision recorded');
export const useExperimentDocument = (id: string) =>
  useAction('experiments', (v: { file: File; kind: string; note?: string }) => experimentsApi.addDocument(id, v.file, v.kind, v.note), 'File added');
export const useRemoveExperimentDocument = (id: string) => useAction('experiments', (docId: string) => experimentsApi.removeDocument(id, docId));

// -------------------------------------------------------- project planning

export const useProjectPlanning = (id: string, enabled = true) =>
  useQuery({ queryKey: ['project-planning', id], queryFn: () => projectPlanningApi.get(id), enabled: Boolean(id) && enabled, retry: false });

export function useProjectPlanningActions(id: string) {
  const root = 'project-planning';
  return {
    addLine: useAction(root, (b: Parameters<typeof projectPlanningApi.addLine>[1]) => projectPlanningApi.addLine(id, b)),
    updateLine: useAction(root, (v: { lineId: string; body: Parameters<typeof projectPlanningApi.updateLine>[2] }) => projectPlanningApi.updateLine(id, v.lineId, v.body)),
    removeLine: useAction(root, (lineId: string) => projectPlanningApi.removeLine(id, lineId)),
    addResource: useAction(root, (b: Parameters<typeof projectPlanningApi.addResource>[1]) => projectPlanningApi.addResource(id, b)),
    updateResource: useAction(root, (v: { resourceId: string; body: Parameters<typeof projectPlanningApi.updateResource>[2] }) => projectPlanningApi.updateResource(id, v.resourceId, v.body)),
    removeResource: useAction(root, (resourceId: string) => projectPlanningApi.removeResource(id, resourceId)),
    addRisk: useAction(root, (b: Parameters<typeof projectPlanningApi.addRisk>[1]) => projectPlanningApi.addRisk(id, b)),
    updateRisk: useAction(root, (v: { riskId: string; body: Parameters<typeof projectPlanningApi.updateRisk>[2] }) => projectPlanningApi.updateRisk(id, v.riskId, v.body)),
    addDocument: useAction(root, (v: { file: File; kind: string; note?: string }) => projectPlanningApi.addDocument(id, v.file, v.kind, v.note), 'File added'),
    removeDocument: useAction(root, (docId: string) => projectPlanningApi.removeDocument(id, docId)),
  };
}

// ------------------------------------------------------------ event plans

export const useEventPlan = (id: string) =>
  useQuery({ queryKey: ['event-plan', id], queryFn: () => eventPlanApi.get(id), enabled: Boolean(id) });

export function useEventPlanActions(id: string) {
  // The event page reads the estimate and status from the event itself, so a plan change refreshes both.
  const root = ['event-plan', 'events'];
  return {
    start: useAction(root, () => eventPlanApi.start(id), 'Budget plan started'),
    update: useAction(root, (b: Parameters<typeof eventPlanApi.update>[1]) => eventPlanApi.update(id, b), 'Saved'),
    addLine: useAction(root, (b: Parameters<typeof eventPlanApi.addLine>[1]) => eventPlanApi.addLine(id, b)),
    updateLine: useAction(root, (v: { lineId: string; body: Parameters<typeof eventPlanApi.updateLine>[2] }) => eventPlanApi.updateLine(id, v.lineId, v.body)),
    removeLine: useAction(root, (lineId: string) => eventPlanApi.removeLine(id, lineId)),
    submit: useAction(root, (comment?: string) => eventPlanApi.submit(id, comment), 'Submitted for approval'),
    decide: useAction(root, (v: { action: 'APPROVE' | 'REJECT' | 'RETURN'; comment?: string }) => eventPlanApi.decide(id, v.action, v.comment), 'Decision recorded'),
    addDocument: useAction(root, (v: { file: File; kind: string; note?: string }) => eventPlanApi.addDocument(id, v.file, v.kind, v.note), 'File added'),
    removeDocument: useAction(root, (docId: string) => eventPlanApi.removeDocument(id, docId)),
  };
}

// ------------------------------------------------------- asset lifecycle

export const useAssetLifecycle = (id: string) =>
  useQuery({ queryKey: ['asset-lifecycle', 'one', id], queryFn: () => assetLifecycleApi.get(id), enabled: Boolean(id) });

export const useLifecycleList = (filters: LifecycleFilters) =>
  useQuery({ queryKey: ['asset-lifecycle', 'list', filters], queryFn: () => assetLifecycleApi.list(filters), placeholderData: keepPreviousData });

export function useAssetLifecycleActions(id: string) {
  const root = 'asset-lifecycle';
  return {
    register: useAction(root, (b: Record<string, string>) => assetLifecycleApi.register(id, b), 'Asset registered'),
    update: useAction(root, (b: Record<string, string>) => assetLifecycleApi.update(id, b), 'Saved'),
    startMaintenance: useAction(root, (note: string) => assetLifecycleApi.startMaintenance(id, note), 'Sent for repair'),
    finishMaintenance: useAction(root, (b: Parameters<typeof assetLifecycleApi.finishMaintenance>[1]) => assetLifecycleApi.finishMaintenance(id, b), 'Back in service'),
    request: useAction(root, (b: Parameters<typeof assetLifecycleApi.request>[1]) => assetLifecycleApi.request(id, b), 'Request sent for approval'),
    decide: useAction(root, (v: { requestId: string; decision: 'APPROVE' | 'REJECT'; comment?: string }) => assetLifecycleApi.decide(id, v.requestId, v.decision, v.comment), 'Decision recorded'),
    addDocument: useAction(root, (v: { file: File; kind: string; note?: string }) => assetLifecycleApi.addDocument(id, v.file, v.kind, v.note), 'File added'),
    removeDocument: useAction(root, (docId: string) => assetLifecycleApi.removeDocument(id, docId)),
  };
}
