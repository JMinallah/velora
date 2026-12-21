"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Plus, Sparkles } from "lucide-react";
import { DocumentList } from "@/components/documents/DocumentList";
import { FileUpload } from "@/components/documents/FileUpload";
import { Button } from "@/components/ui/button";
import type { DocumentRecord, MissionRecord } from "@/domain/collections";

export default function DocumentsPage() {
  const [missions, setMissions] = useState<MissionRecord[]>([]);
  const [isLoadingMissions, setIsLoadingMissions] = useState(true);
  const [activeMissionId, setActiveMissionId] = useState("");
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [isLoadingDocs, setIsLoadingDocs] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadMissions() {
      try {
        setIsLoadingMissions(true);
        const response = await fetch("/api/missions");
        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data?.success) {
          throw new Error(data?.error || "Failed to load missions");
        }

        if (cancelled) return;

        setMissions(data.data ?? []);
        setActiveMissionId((current) => current || data.data?.[0]?.id || "");
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Failed to load missions");
        }
      } finally {
        if (!cancelled) setIsLoadingMissions(false);
      }
    }

    loadMissions();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeMissionId) return;

    let cancelled = false;

    async function loadDocuments() {
      try {
        setIsLoadingDocs(true);
        setError(null);
        const response = await fetch(`/api/missions/${activeMissionId}/documents`);
        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data?.success) {
          throw new Error(data?.error || "Failed to load documents");
        }

        if (!cancelled) {
          setDocuments(data.data ?? []);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Failed to load documents");
        }
      } finally {
        if (!cancelled) setIsLoadingDocs(false);
      }
    }

    loadDocuments();

    return () => {
      cancelled = true;
    };
  }, [activeMissionId]);

  const activeMission = missions.find((mission) => mission.id === activeMissionId);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">
          Document Intelligence
        </h1>
        <p className="text-muted-foreground">
          Upload passports, offer letters, leases and more. Velora reads them and
          pulls out the key details for you to confirm — files are stored privately.
        </p>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      {!isLoadingMissions && missions.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-border bg-background p-10 text-center">
          <h2 className="text-xl font-semibold">Create a mission first</h2>
          <p className="max-w-sm text-sm text-muted-foreground">
            Documents are stored privately inside a mission so Velora can connect expiry dates and confirmed facts to your plan.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href="/mission/new">
                <Plus /> Plan it myself
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/onboarding">
                <Sparkles /> Plan with AI
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <label htmlFor="documents-mission" className="text-sm font-medium">
              Mission
            </label>
            <select
              id="documents-mission"
              value={activeMissionId}
              onChange={(event) => setActiveMissionId(event.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            >
              {missions.map((mission) => (
                <option key={mission.id} value={mission.id}>
                  {mission.title}
                </option>
              ))}
            </select>
            {activeMission?.subtitle ? (
              <p className="text-xs text-muted-foreground">{activeMission.subtitle}</p>
            ) : null}
          </div>
          <div className="grid gap-8 lg:grid-cols-2">
            <div className="flex flex-col gap-8">
              <FileUpload
                missionId={activeMissionId}
                onUploaded={(document) =>
                  setDocuments((current) => [document, ...current.filter((d) => d.id !== document.id)])
                }
              />
            </div>
            <div className="flex flex-col gap-8">
              {isLoadingDocs ? (
                <p className="text-sm text-muted-foreground">Loading documents…</p>
              ) : (
                <DocumentList
                  missionId={activeMissionId}
                  documents={documents}
                  onDeleted={(id) => setDocuments((current) => current.filter((d) => d.id !== id))}
                  onUpdated={(doc) => setDocuments((current) => current.map((d) => (d.id === doc.id ? doc : d)))}
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
