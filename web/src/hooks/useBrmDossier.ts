import { useCallback, useEffect, useState } from "react";
import {
  addHebergement,
  deleteDossierFile,
  deleteHebergement,
  getDossier,
  saveDossier,
  uploadDossierFile,
  type Dossier,
  type DossierFile,
  type DossierFileKind,
  type DossierInput,
} from "../api/brmDossier";

export function useBrmDossier(brmEventId: string) {
  // undefined = chargement en cours, null = pas encore de dossier pour ce BRM
  const [dossier, setDossier] = useState<Dossier | null | undefined>(undefined);
  const [files, setFiles] = useState<DossierFile[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const d = await getDossier(brmEventId);
      setDossier(d);
      setFiles(d?.files ?? []);
    } catch {
      setError("Impossible de charger le dossier.");
    }
  }, [brmEventId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Les pièces ont leur propre état : enregistrer le formulaire ne les recharge pas, et
  // ajouter une pièce ne touche pas à ce qui est en cours de saisie.
  const save = useCallback(
    async (input: DossierInput) => {
      const d = await saveDossier(brmEventId, input);
      setDossier(d);
      return d;
    },
    [brmEventId],
  );

  const upload = useCallback(
    async (kind: DossierFileKind, file: File, hebergementId?: string) => {
      const f = await uploadDossierFile(brmEventId, kind, file, hebergementId);
      setFiles((prev) => [f, ...prev]);
    },
    [brmEventId],
  );

  const remove = useCallback(
    async (fileId: string) => {
      await deleteDossierFile(brmEventId, fileId);
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
    },
    [brmEventId],
  );

  // Ajouter / retirer un logement : renvoie le logement créé ; la page garde sa saisie en cours.
  const addLogement = useCallback(
    async (libelle?: string) => {
      const r = await addHebergement(brmEventId, libelle);
      return r.dossier.hebergements.find((h) => h.id === r.hebergementId)!;
    },
    [brmEventId],
  );

  const removeLogement = useCallback(
    async (hebergementId: string) => {
      const d = await deleteHebergement(brmEventId, hebergementId);
      setFiles(d?.files ?? []); // ses pièces sont passées dans « Autres pièces »
    },
    [brmEventId],
  );

  return { dossier, files, loading: dossier === undefined && !error, error, refresh, save, upload, remove, addLogement, removeLogement };
}
