"use client";

import { useState } from "react";
import { IconLoader2, IconPlus, IconTrash } from "@tabler/icons-react";
import { toast } from "sonner";

import { apiFetch, ClientApiError } from "@/lib/client/api";
import { useApiSWR, usePortalMutate } from "@/lib/client/use-api-swr";
import { PORTAL_OPTIONS_KEY } from "@/lib/client/use-portal-options";

const LEARNER_PROGRAMS_KEY = "/api/v1/masters/learner-programs";

type LearnerProgram = {
  learnerProgramId: string | null;
  name: string;
  learnerCount: number;
};

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof ClientApiError ? error.message : fallback;
}

export default function LearnerProgramsPanel() {
  const { data: programs, error } = useApiSWR<LearnerProgram[]>(LEARNER_PROGRAMS_KEY);
  const { revalidateKeys } = usePortalMutate();
  const [name, setName] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleAdd(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsAdding(true);

    try {
      const added = await apiFetch<LearnerProgram>(LEARNER_PROGRAMS_KEY, {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      setName("");
      toast.success(`${added.name} added`);
      await revalidateKeys(LEARNER_PROGRAMS_KEY, PORTAL_OPTIONS_KEY);
    } catch (caught) {
      toast.error(getErrorMessage(caught, "Unable to add the program"));
    } finally {
      setIsAdding(false);
    }
  }

  async function handleDelete(learnerProgramId: string, programName: string) {
    if (!window.confirm(`Delete ${programName}? This cannot be undone.`)) {
      return;
    }
    setDeletingId(learnerProgramId);

    try {
      await apiFetch(`${LEARNER_PROGRAMS_KEY}/${learnerProgramId}`, { method: "DELETE" });
      toast.success(`${programName} deleted`);
      await revalidateKeys(LEARNER_PROGRAMS_KEY, PORTAL_OPTIONS_KEY);
    } catch (caught) {
      toast.error(getErrorMessage(caught, "Unable to delete the program"));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="max-w-3xl space-y-4 p-4 sm:p-5">
      <p className="text-sm text-slate-600">
        These are the programs you choose for a learner, such as Farmer or CSR. A new program appears in the learner
        form, Excel templates, filters and reports. Download a fresh Excel template after adding one.
      </p>

      <form onSubmit={handleAdd} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <label htmlFor="learner-program-name" className="text-sm font-medium text-slate-700">
          New program name
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            id="learner-program-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            required
            aria-describedby="learner-program-hint"
            className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none transition focus:border-sky-300"
          />
          <button
            type="submit"
            disabled={isAdding || name.trim().length < 2}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-60"
          >
            {isAdding ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconPlus className="h-4 w-4" />}
            Add program
          </button>
        </div>
        <p id="learner-program-hint" className="mt-2 text-xs text-slate-500">
          Check the spelling first. The name cannot be changed later, and a program with learners cannot be deleted.
        </p>
      </form>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {getErrorMessage(error, "Unable to load programs")}
        </div>
      ) : !programs ? (
        <div className="flex justify-center py-10 text-slate-400">
          <IconLoader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3">Program</th>
                <th className="px-4 py-3">Learners</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {programs.map(({ learnerProgramId, learnerCount, name: programName }) => (
                <tr key={programName}>
                  <td className="px-4 py-3 font-medium text-slate-900">{programName}</td>
                  <td className="px-4 py-3 text-slate-600">{learnerCount.toLocaleString("en-IN")}</td>
                  <td className="px-4 py-3 text-right">
                    {!learnerProgramId ? (
                      <span className="text-xs text-slate-400">Default</span>
                    ) : learnerCount > 0 ? (
                      <span className="text-xs text-slate-400">In use</span>
                    ) : (
                      <button
                        type="button"
                        disabled={deletingId === learnerProgramId}
                        onClick={() => void handleDelete(learnerProgramId, programName)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-60"
                      >
                        {deletingId === learnerProgramId ? (
                          <IconLoader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <IconTrash className="h-3.5 w-3.5" />
                        )}
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
