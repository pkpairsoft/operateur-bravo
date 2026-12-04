// Relais Drive d'Opérateur Bravo — à coller dans un projet Apps Script (script.google.com)
// déployé en « Application Web », exécuté en tant que propriétaire du Drive, accès « Tout le monde ».
// Le bot envoie chaque fichier ici ; le script le range dans le dossier des enregistrements.
// La clé ci-dessous doit être identique à celle de l'URL enregistrée dans le secret GitHub DRIVE_UPLOAD_URL.

const KEY = "CHANGER_MOI";
const PARENT_ID = "ID_DU_DOSSIER_DRIVE";

function doPost(e) {
  try {
    if ((e.parameter.key || "") !== KEY) return out_({ ok: false, error: "clé invalide" });
    const p = JSON.parse(e.postData.contents);
    const parent = DriveApp.getFolderById(PARENT_ID);
    const found = parent.getFoldersByName(p.folder);
    const folder = found.hasNext() ? found.next() : parent.createFolder(p.folder);
    const blob = Utilities.newBlob(Utilities.base64Decode(p.data), p.mime, p.name);
    const file = folder.createFile(blob);
    return out_({ ok: true, id: file.getId() });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// À lancer une fois à la main pour donner l'autorisation Drive.
function autoriser() {
  Logger.log("Dossier : " + DriveApp.getFolderById(PARENT_ID).getName());
}
