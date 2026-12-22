// En-tête Content-Disposition sûr pour n'importe quel nom de fichier (accents, ’, emoji…).
//
// Un en-tête HTTP n'accepte pas tous les caractères : Node refuse par exemple « ’ » (U+2019)
// et renvoie une erreur 500 (ERR_INVALID_CHAR). Méthode standard (RFC 6266 / 5987) :
// `filename` en ASCII pur pour les vieux logiciels, `filename*` avec le vrai nom en UTF-8.

function asciiFallback(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // é → e
      .replace(/[^\x20-\x7e]/g, "_") // tout le reste hors ASCII imprimable
      .replace(/["\\]/g, "_")
      .trim()
      .slice(0, 150) || "fichier"
  );
}

function rfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function contentDisposition(type: "inline" | "attachment", fileName: string | null | undefined): string {
  const name = (fileName ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "") // caractères de contrôle (retours à la ligne…)
    .replace(/[/\\]/g, "_")
    .trim()
    .slice(0, 200) || "fichier";
  return `${type}; filename="${asciiFallback(name)}"; filename*=UTF-8''${rfc5987(name)}`;
}
