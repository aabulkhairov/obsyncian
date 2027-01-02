import { Component, MarkdownRenderer, Modal, Plugin, setIcon } from "obsidian";
import { currentLang, t, type Lang } from "./i18n";

export interface ReleaseNote {
  version: string;
  notes: string; // markdown
  // The same in the other interface languages; one left out shows in English.
  translations?: Partial<Record<Exclude<Lang, "en">, string>>;
}

export function notesText(entry: ReleaseNote): string {
  const l = currentLang();
  return (l !== "en" && entry.translations?.[l]) || entry.notes;
}

// Newest first. Add a new entry at the top for every release with
// user-facing changes — that's the whole "changelog". Keep it short and
// benefit-oriented; this is what pops up after an update.
export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: "1.0.76",
    notes: [
      "### 🧹 Moves no longer get stuck",
      "A file left on the disk that Obsidian didn't show could block a note from being moved or downloaded, and “Destination file already exists!” came back on every sync. Syncian now sorts it out: an identical copy is removed, and a different file is kept next to the note with “conflict” in its name.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🧹 Переносы больше не застревают",
        "Если на диске лежал файл, который Obsidian не показывал, заметка не могла переместиться или скачаться на его место, и ошибка «Destination file already exists!» повторялась при каждой синхронизации. Теперь Syncian разбирается сам: одинаковую копию убирает, а отличающийся файл сохраняет рядом, с пометкой conflict в имени.",
      ].join("\n"),
      de: [
        "### 🧹 Verschieben bleibt nicht mehr hängen",
        "Lag auf der Festplatte eine Datei, die Obsidian nicht anzeigte, konnte eine Notiz nicht an ihre Stelle verschoben oder geladen werden, und „Destination file already exists!“ kam bei jeder Synchronisierung wieder. Syncian löst das jetzt selbst: Eine gleiche Kopie wird entfernt, eine abweichende Datei bleibt daneben erhalten, mit „conflict“ im Namen.",
      ].join("\n"),
      fr: [
        "### 🧹 Les déplacements ne restent plus bloqués",
        "Un fichier présent sur le disque mais invisible dans Obsidian pouvait empêcher une note d'être déplacée ou téléchargée à sa place, et « Destination file already exists! » revenait à chaque synchronisation. Syncian règle maintenant cela tout seul : une copie identique est supprimée, et un fichier différent est conservé à côté, avec « conflict » dans son nom.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.75",
    notes: [
      "### 🧩 Canvases from Claude, on your site",
      "On a canvas in Claude, select all and copy, then paste into a note on your computer. Syncian saves it in your vault as a file of its own, and when you publish the note, readers can drag, zoom and open it full screen.",
      "",
      "### 🔑 Open a private site in parts",
      "Add an `access` property to your notes, for example `access: January`. Your AI assistant, connected to your Obsyncian account, can then open only the chosen parts to a reader. Notes without the property stay closed to that reader, and people you let into the whole site still see everything.",
      "",
      "### ✉️ Login opens on Email",
      "Email is now the first tab on the login screen. Telegram is right next to it, and if you log in with Telegram, nothing changes for you.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🧩 Канвасы из Claude на сайте",
        "В канвасе Claude выдели всё, скопируй и вставь в заметку на компьютере. Syncian сохранит его в хранилище отдельным файлом, а после публикации заметки читатели смогут двигать его, приближать и открывать на весь экран.",
        "",
        "### 🔑 Закрытый сайт можно открывать по частям",
        "Добавь заметкам свойство `access`, например `access: январь`. ИИ-ассистент, подключённый к твоему аккаунту Obsyncian, откроет читателю только выбранные части. Заметки без этого свойства останутся для него закрыты, а те, кому открыт весь сайт, по-прежнему видят всё.",
        "",
        "### ✉️ Вход начинается с почты",
        "На экране входа первой теперь открывается вкладка «Почта». Telegram рядом, и если вход был через него, ничего не изменится.",
      ].join("\n"),
      de: [
        "### 🧩 Canvas aus Claude auf deiner Website",
        "Wähle in einem Canvas in Claude alles aus, kopiere es und füge es am Computer in eine Notiz ein. Syncian speichert es als eigene Datei im Vault, und wenn du die Notiz veröffentlichst, können Leser es verschieben, zoomen und im Vollbild öffnen.",
        "",
        "### 🔑 Private Website in Teilen freigeben",
        "Gib deinen Notizen die Eigenschaft `access`, zum Beispiel `access: Januar`. Dein KI-Assistent, der mit deinem Obsyncian-Konto verbunden ist, kann einem Leser dann nur die gewählten Teile öffnen. Notizen ohne diese Eigenschaft bleiben für ihn geschlossen, und wer die ganze Website lesen darf, sieht weiterhin alles.",
        "",
        "### ✉️ Anmeldung beginnt mit E-Mail",
        "E-Mail ist jetzt der erste Tab bei der Anmeldung. Telegram steht direkt daneben, und wenn du dich damit anmeldest, ändert sich für dich nichts.",
      ].join("\n"),
      fr: [
        "### 🧩 Les canevas de Claude sur votre site",
        "Dans un canevas de Claude, sélectionnez tout, copiez, puis collez dans une note sur votre ordinateur. Syncian l'enregistre dans le coffre comme un fichier à part, et une fois la note publiée, les lecteurs peuvent le déplacer, zoomer et l'ouvrir en plein écran.",
        "",
        "### 🔑 Ouvrir un site privé par parties",
        "Ajoutez la propriété `access` à vos notes, par exemple `access: janvier`. Votre assistant IA, connecté à votre compte Obsyncian, peut alors n'ouvrir à un lecteur que les parties choisies. Les notes sans cette propriété lui restent fermées, et ceux qui ont accès à tout le site voient toujours tout.",
        "",
        "### ✉️ La connexion s'ouvre sur l'e-mail",
        "L'e-mail est désormais le premier onglet de l'écran de connexion. Telegram est juste à côté, et si vous l'utilisez, rien ne change pour vous.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.74",
    notes: [
      "### 🕘 Earlier versions and deleted files",
      "Run **Show earlier versions of this file** to see how a note looked before and restore it, or **Open deleted files** to bring one back. Both go 30 days back.",
      "",
      "### 📱 Connect a phone with a QR code",
      "**Settings → Syncian → Connect another device** shows a code. Scan it with the phone, confirm, and it syncs. An encrypted vault still asks for its passphrase there.",
      "",
      "### 🗺️ Canvases merge card by card",
      "Two devices can change the same canvas: cards and arrows from both stay. A second file appears only when it can't be done without losing something.",
      "",
      "### ⚡ Notes first",
      "A new device gets all your notes before the pictures and videos. And if the plugin's saved state is ever damaged, it recovers from a spare copy.",
      "",
      "### 🔖 Settings lists are put together",
      "Bookmarks added on two devices at the same time all stay now, and so do plugins turned on. Before, one device's list replaced the other's.",
      "",
      "### 🎬 Files up to 250 MB on Plus",
      "Files between 200 and 250 MB were skipped without a word. They sync now, and anything larger is listed in the sidebar with the reason.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🕘 Прежние версии и удалённые файлы",
        "Команда **Показать прежние версии файла** покажет, какой заметка была раньше, и восстановит её, а **Открыть удалённые файлы** вернёт удалённое. И то и другое за последние 30 дней.",
        "",
        "### 📱 Телефон подключается по QR-коду",
        "**Настройки → Syncian → Подключить другое устройство** покажет код. Отсканируйте его телефоном, подтвердите, и синхронизация пойдёт. Парольную фразу зашифрованного хранилища там всё равно нужно ввести.",
        "",
        "### 🗺️ Холсты объединяются по карточкам",
        "Один холст можно менять на двух устройствах: карточки и стрелки с обоих останутся. Второй файл появится, только если иначе что-то потеряется.",
        "",
        "### ⚡ Сначала заметки",
        "Новое устройство сначала получает все заметки, а потом картинки и видео. А если сохранённое состояние плагина повредится, он возьмёт запасную копию.",
        "",
        "### 🔖 Списки в настройках складываются",
        "Закладки, добавленные на двух устройствах одновременно, теперь остаются все, и включённые плагины тоже. Раньше список одного устройства заменял список другого.",
        "",
        "### 🎬 Файлы до 250 МБ на Plus",
        "Файлы от 200 до 250 МБ молча пропускались. Теперь они синхронизируются, а те, что больше, видны в боковой панели вместе с причиной.",
      ].join("\n"),
      de: [
        "### 🕘 Frühere Versionen und gelöschte Dateien",
        "**Frühere Versionen dieser Datei anzeigen** zeigt, wie eine Notiz vorher aussah, und stellt sie wieder her. **Gelöschte Dateien öffnen** holt Gelöschtes zurück. Beides reicht 30 Tage zurück.",
        "",
        "### 📱 Handy per QR-Code verbinden",
        "**Einstellungen → Syncian → Weiteres Gerät verbinden** zeigt einen Code. Scanne ihn mit dem Handy, bestätige, und es synchronisiert. Ein verschlüsselter Vault fragt dort weiterhin nach der Passphrase.",
        "",
        "### 🗺️ Canvas wird Karte für Karte zusammengeführt",
        "Zwei Geräte können dasselbe Canvas ändern: Karten und Pfeile von beiden bleiben. Eine zweite Datei entsteht nur, wenn sonst etwas verloren ginge.",
        "",
        "### ⚡ Notizen zuerst",
        "Ein neues Gerät bekommt erst alle Notizen, dann Bilder und Videos. Und wird der gespeicherte Zustand des Plugins beschädigt, hilft eine Reservekopie.",
        "",
        "### 🔖 Listen in den Einstellungen werden zusammengeführt",
        "Lesezeichen, die gleichzeitig auf zwei Geräten hinzukommen, bleiben jetzt alle erhalten, eingeschaltete Plugins ebenso. Bisher ersetzte die Liste des einen Geräts die des anderen.",
        "",
        "### 🎬 Dateien bis 250 MB mit Plus",
        "Dateien zwischen 200 und 250 MB wurden stillschweigend übersprungen. Jetzt werden sie synchronisiert, und größere stehen mit dem Grund in der Seitenleiste.",
      ].join("\n"),
      fr: [
        "### 🕘 Versions antérieures et fichiers supprimés",
        "**Afficher les versions antérieures de ce fichier** montre une note telle qu'elle était et la restaure ; **Ouvrir les fichiers supprimés** ramène ce qui a été supprimé. Dans les deux cas, sur 30 jours.",
        "",
        "### 📱 Connecter un téléphone avec un code QR",
        "**Paramètres → Syncian → Connecter un autre appareil** affiche un code. Scannez-le avec le téléphone, confirmez, et il se synchronise. Un coffre chiffré y demande toujours sa phrase secrète.",
        "",
        "### 🗺️ Les canevas fusionnent carte par carte",
        "Deux appareils peuvent modifier le même canevas : les cartes et les flèches des deux restent. Un second fichier n'apparaît que si quelque chose serait perdu sinon.",
        "",
        "### ⚡ Les notes d'abord",
        "Un nouvel appareil reçoit toutes les notes avant les images et les vidéos. Et si l'état enregistré du module est endommagé, il reprend une copie de secours.",
        "",
        "### 🔖 Les listes des réglages sont réunies",
        "Les signets ajoutés en même temps sur deux appareils sont désormais tous conservés, tout comme les plugins activés. Avant, la liste d'un appareil remplaçait celle de l'autre.",
        "",
        "### 🎬 Fichiers jusqu'à 250 Mo avec Plus",
        "Les fichiers de 200 à 250 Mo étaient ignorés sans rien dire. Ils sont maintenant synchronisés, et les plus gros apparaissent dans le panneau latéral avec la raison.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.73",
    notes: [
      "### 📁 Folders sync too, even empty ones",
      "Create, rename or delete a folder on one device and the others follow. Empty folders that differ today will appear on all your devices once; delete the ones you don't need on any of them. This starts when **all your devices** have version 1.0.73, so please update each one.",
      "",
      "### 🛡️ Safer moves and renames",
      "We ran tens of thousands of random sync histories and fixed what they turned up: notes that could vanish when an old name was reused, edits that stayed on one device, and “Destination file already exists!” that never went away.",
      "",
      "### ⚡ Changes arrive sooner",
      "Edits made on two devices at nearly the same moment no longer wait for the next timed sync.",
    ].join("\n"),
    translations: {
      ru: [
        "### 📁 Папки тоже синхронизируются, даже пустые",
        "Создайте, переименуйте или удалите папку на одном устройстве, и на других произойдёт то же самое. Пустые папки, которые сейчас различаются, один раз появятся на всех устройствах; ненужные удалите на любом из них. Это заработает, когда версия 1.0.73 будет на **всех ваших устройствах**, поэтому обновите каждое.",
        "",
        "### 🛡️ Надёжнее переносы и переименования",
        "Мы прогнали десятки тысяч случайных историй синхронизации и исправили то, что нашлось: заметка могла пропасть, если старое имя использовали снова, правка могла остаться на одном устройстве, а ошибка «Destination file already exists!» не уходила.",
        "",
        "### ⚡ Изменения приходят быстрее",
        "Правки, сделанные на двух устройствах почти одновременно, больше не ждут следующей синхронизации по таймеру.",
      ].join("\n"),
      de: [
        "### 📁 Auch Ordner werden synchronisiert, sogar leere",
        "Erstelle, benenne oder lösche einen Ordner auf einem Gerät, und die anderen ziehen nach. Leere Ordner, die sich heute unterscheiden, erscheinen einmalig auf allen Geräten; lösche die überflüssigen auf einem beliebigen. Das beginnt, sobald **alle deine Geräte** Version 1.0.73 haben, also aktualisiere bitte jedes.",
        "",
        "### 🛡️ Sichereres Verschieben und Umbenennen",
        "Wir haben Zehntausende zufällige Synchronisierungsverläufe durchgespielt und behoben, was dabei auffiel: Notizen, die bei einem wiederverwendeten Namen verschwinden konnten, Änderungen, die auf einem Gerät blieben, und „Destination file already exists!“, das nie verschwand.",
        "",
        "### ⚡ Änderungen kommen schneller an",
        "Fast gleichzeitige Änderungen auf zwei Geräten warten nicht mehr auf die nächste zeitgesteuerte Synchronisierung.",
      ].join("\n"),
      fr: [
        "### 📁 Les dossiers se synchronisent aussi, même vides",
        "Créez, renommez ou supprimez un dossier sur un appareil, et les autres suivent. Les dossiers vides qui diffèrent aujourd'hui apparaîtront une fois sur tous vos appareils ; supprimez ceux dont vous n'avez pas besoin sur n'importe lequel. Cela commence quand **tous vos appareils** ont la version 1.0.73 : pensez à mettre chacun à jour.",
        "",
        "### 🛡️ Déplacements et renommages plus sûrs",
        "Nous avons rejoué des dizaines de milliers d'historiques de synchronisation aléatoires et corrigé ce qu'ils ont révélé : des notes qui pouvaient disparaître quand un ancien nom était réutilisé, des modifications restées sur un seul appareil, et « Destination file already exists! » qui ne partait jamais.",
        "",
        "### ⚡ Les changements arrivent plus vite",
        "Des modifications faites presque en même temps sur deux appareils n'attendent plus la prochaine synchronisation programmée.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.72",
    notes: [
      "### ⌨️ Open settings in one step",
      "New command **“Syncian: Open settings”** in the command palette (Cmd/Ctrl+P) goes straight to the plugin's settings. You can give it a keyboard shortcut too.",
    ].join("\n"),
    translations: {
      ru: [
        "### ⌨️ Настройки в один шаг",
        "Новая команда **«Syncian: Открыть настройки»** в палитре команд (Cmd/Ctrl+P) открывает сразу настройки плагина. Ей можно назначить и сочетание клавиш.",
      ].join("\n"),
      de: [
        "### ⌨️ Einstellungen in einem Schritt",
        "Der neue Befehl **„Syncian: Einstellungen öffnen“** in der Befehlspalette (Cmd/Strg+P) führt direkt zu den Einstellungen des Plugins. Du kannst ihm auch ein Tastenkürzel geben.",
      ].join("\n"),
      fr: [
        "### ⌨️ Les paramètres en une étape",
        "La nouvelle commande **« Syncian: Ouvrir les paramètres »** de la palette de commandes (Cmd/Ctrl+P) mène directement aux paramètres du plugin. Vous pouvez aussi lui attribuer un raccourci clavier.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.71",
    notes: [
      "### 📜 Sync history",
      "The **History** button in the Syncian panel lists which files were downloaded, uploaded, renamed or deleted, and when. You can search it by file name. The list stays on this device.",
      "",
      "### ⏸ Deletions on hold are easy to spot",
      "When many files go missing at once, Syncian asks before deleting them everywhere. The question now stays on screen, shows the files, and has the buttons right there. If it goes unanswered for a while, you get a message in Telegram or by email.",
      "",
      "### 📁 No more empty folders after a move",
      "Move a folder on one device, and its old empty copy no longer stays behind on the others.",
    ].join("\n"),
    translations: {
      ru: [
        "### 📜 История синхронизации",
        "Кнопка **История** на панели Syncian показывает, какие файлы и когда были скачаны, загружены, переименованы или удалены. Есть поиск по имени файла. Список хранится только на этом устройстве.",
        "",
        "### ⏸ Отложенные удаления теперь заметны",
        "Когда пропадает сразу много файлов, Syncian спрашивает, прежде чем удалить их везде. Теперь вопрос остаётся на экране, показывает список файлов, и кнопки сразу под рукой. Если долго не отвечать, придёт сообщение в Telegram или на почту.",
        "",
        "### 📁 Никаких пустых папок после переноса",
        "Если перенести папку на одном устройстве, на других больше не остаётся её старая пустая копия.",
      ].join("\n"),
      de: [
        "### 📜 Synchronisierungsverlauf",
        "Die Schaltfläche **Verlauf** in der Syncian-Leiste zeigt, welche Dateien wann heruntergeladen, hochgeladen, umbenannt oder gelöscht wurden. Du kannst nach Dateinamen suchen. Die Liste bleibt auf diesem Gerät.",
        "",
        "### ⏸ Zurückgehaltene Löschungen fallen jetzt auf",
        "Fehlen plötzlich viele Dateien, fragt Syncian nach, bevor es sie überall löscht. Die Frage bleibt jetzt auf dem Bildschirm, zeigt die Dateien und hat die Schaltflächen gleich dabei. Bleibt sie länger unbeantwortet, bekommst du eine Nachricht per Telegram oder E-Mail.",
        "",
        "### 📁 Keine leeren Ordner mehr nach dem Verschieben",
        "Verschiebst du einen Ordner auf einem Gerät, bleibt auf den anderen keine leere alte Kopie mehr zurück.",
      ].join("\n"),
      fr: [
        "### 📜 Historique de synchronisation",
        "Le bouton **Historique** du panneau Syncian montre quels fichiers ont été téléchargés, envoyés, renommés ou supprimés, et quand. Vous pouvez chercher par nom de fichier. La liste reste sur cet appareil.",
        "",
        "### ⏸ Les suppressions en attente se voient enfin",
        "Quand beaucoup de fichiers disparaissent d'un coup, Syncian demande avant de les supprimer partout. La question reste maintenant à l'écran, montre les fichiers et propose les boutons sur place. Sans réponse au bout d'un moment, vous recevez un message sur Telegram ou par e-mail.",
        "",
        "### 📁 Plus de dossiers vides après un déplacement",
        "Si vous déplacez un dossier sur un appareil, son ancienne copie vide ne reste plus sur les autres.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.70",
    notes: [
      "### 👯 Identical files no longer stuck after a rename",
      "If a renamed folder held several files with the same content, older versions could mix up their names, and “Destination file already exists!” came back on every sync. Syncian now sorts the names out by itself. Your files aren't touched.",
    ].join("\n"),
    translations: {
      ru: [
        "### 👯 Одинаковые файлы больше не застревают после переименования",
        "Если в переименованной папке было несколько файлов с одинаковым содержимым, прежние версии могли перепутать их имена, и ошибка «Destination file already exists!» повторялась при каждой синхронизации. Теперь Syncian сам разбирается с именами. Ваши файлы при этом не меняются.",
      ].join("\n"),
      de: [
        "### 👯 Gleiche Dateien bleiben nach dem Umbenennen nicht mehr hängen",
        "Lagen in einem umbenannten Ordner mehrere Dateien mit gleichem Inhalt, konnten ältere Versionen ihre Namen verwechseln, und „Destination file already exists!“ kam bei jeder Synchronisierung wieder. Syncian ordnet die Namen jetzt selbst. Deine Dateien bleiben unverändert.",
      ].join("\n"),
      fr: [
        "### 👯 Les fichiers identiques ne restent plus bloqués après un renommage",
        "Si un dossier renommé contenait plusieurs fichiers au contenu identique, les versions précédentes pouvaient confondre leurs noms, et « Destination file already exists! » revenait à chaque synchronisation. Syncian remet maintenant les noms en ordre tout seul. Vos fichiers ne sont pas modifiés.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.69",
    notes: [
      "### 🔠 Renaming “library” to “Library”",
      "Changing only the letter case of a folder's name could fill the phone with “Destination file already exists!” errors. Phones don't allow such a rename, so the folder there now keeps its old name and syncs as usual. On computers the new name arrives in full, along with edits made right after the rename.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🔠 «библиотека» → «Библиотека»",
        "Если в имени папки менялся только регистр буквы, телефон мог показать множество ошибок «Destination file already exists!». Телефоны не разрешают такое переименование, поэтому теперь папка на них остаётся под прежним именем и синхронизируется как обычно. На компьютеры новое имя приходит полностью, вместе с правками, сделанными сразу после переименования.",
      ].join("\n"),
      de: [
        "### 🔠 „bibliothek“ → „Bibliothek“",
        "Wenn sich im Namen eines Ordners nur die Groß- und Kleinschreibung änderte, konnte das Handy viele Fehler „Destination file already exists!“ melden. Handys erlauben so eine Umbenennung nicht, deshalb behält der Ordner dort jetzt seinen alten Namen und wird normal synchronisiert. Auf Computern kommt der neue Name vollständig an, samt Änderungen direkt nach dem Umbenennen.",
      ].join("\n"),
      fr: [
        "### 🔠 « bibliothèque » → « Bibliothèque »",
        "Changer seulement une majuscule ou une minuscule dans le nom d'un dossier pouvait remplir le téléphone d'erreurs « Destination file already exists! ». Les téléphones refusent ce changement : le dossier y garde donc son ancien nom et se synchronise normalement. Sur les ordinateurs, le nouveau nom arrive en entier, avec les modifications faites juste après.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.68",
    notes: [
      "### 🗂 Hidden folders can sync too",
      "Some apps and plugins keep their data in a folder whose name starts with a dot, such as `.beresta`. Obsidian doesn't show these folders, and until now Syncian skipped them. Pick the ones you need under “Hidden folders” in Syncian's settings, on every device.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🗂 Скрытые папки тоже синхронизируются",
        "Некоторые приложения и плагины хранят данные в папке, имя которой начинается с точки, например `.beresta`. Obsidian такие папки не показывает, и раньше Syncian их пропускал. Выберите нужные в настройках Syncian, в пункте «Скрытые папки», на каждом устройстве.",
      ].join("\n"),
      de: [
        "### 🗂 Auch versteckte Ordner werden synchronisiert",
        "Manche Apps und Erweiterungen speichern ihre Daten in einem Ordner, dessen Name mit einem Punkt beginnt, zum Beispiel `.beresta`. Obsidian zeigt solche Ordner nicht an, und bisher hat Syncian sie übersprungen. Wähle die gewünschten in den Einstellungen von Syncian unter „Versteckte Ordner“ aus, auf jedem Gerät.",
      ].join("\n"),
      fr: [
        "### 🗂 Les dossiers cachés se synchronisent aussi",
        "Certaines applications et certains modules gardent leurs données dans un dossier dont le nom commence par un point, comme `.beresta`. Obsidian n'affiche pas ces dossiers et, jusqu'ici, Syncian les ignorait. Choisissez ceux qu'il vous faut dans les paramètres de Syncian, sous « Dossiers cachés », sur chaque appareil.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.67",
    notes: [
      "### 💤 Picks up where it left off after sleep",
      "If your computer fell asleep in the middle of a sync, or a long queue of big files took more than 15 minutes, some files could fail with “HTTP 403” and wait for the next sync. Syncian now renews the expired link and finishes them right away.",
    ].join("\n"),
    translations: {
      ru: [
        "### 💤 Продолжает с того же места после сна",
        "Если компьютер уснул посреди синхронизации или большая очередь файлов шла дольше 15 минут, часть файлов могла завершиться ошибкой «HTTP 403» и ждать следующей синхронизации. Теперь Syncian обновляет устаревшую ссылку и сразу доводит дело до конца.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.66",
    notes: [
      "### 🔗 Site links that open where you are",
      "If Syncian connects through the ru.obsyncian.com mirror, the link to your published site is now shown, copied and opened with the same address, so it works without editing it by hand.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🔗 Ссылки на сайт, которые открываются там, где вы",
        "Если Syncian работает через зеркало ru.obsyncian.com, ссылка на опубликованный сайт теперь показывается, копируется и открывается с тем же адресом, и её не нужно править вручную.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.65",
    notes: [
      "### 📶 Calmer on a shaky connection",
      "When the connection drops while your notes are being sent, or something between your device and our server answers with a momentary error, Syncian now finishes the job on the next sync instead of listing every file as failed. An edit made right after such a break no longer conflicts with your own earlier version.",
    ].join("\n"),
    translations: {
      ru: [
        "### 📶 Спокойнее при плохой связи",
        "Если связь пропала во время отправки заметок или по пути к серверу случился кратковременный сбой, Syncian закончит отправку при следующей синхронизации и не станет показывать ошибку на каждом файле. Правка сразу после такого сбоя больше не конфликтует с вашей же предыдущей версией.",
      ].join("\n"),
      de: [
        "### 📶 Gelassener bei wackliger Verbindung",
        "Wenn die Verbindung beim Senden deiner Notizen abbricht oder unterwegs zum Server kurz etwas hakt, beendet Syncian die Arbeit bei der nächsten Synchronisierung, statt jede Datei als fehlgeschlagen zu melden. Eine Änderung direkt danach gerät nicht mehr mit deiner eigenen früheren Version in Konflikt.",
      ].join("\n"),
      fr: [
        "### 📶 Plus serein quand la connexion est instable",
        "Si la connexion est coupée pendant l'envoi de vos notes, ou si une erreur passagère survient en route vers notre serveur, Syncian termine à la synchronisation suivante au lieu de signaler chaque fichier en échec. Une modification faite juste après n'entre plus en conflit avec votre propre version précédente.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.64",
    notes: [
      "### 🌐 Syncian in Russian, German and French",
      "Settings, the sidebar, commands and notices now follow Obsidian's own language. Nothing to switch on: if Obsidian is in Russian, German or French, so is Syncian. In any other language it stays in English.",
    ].join("\n"),
    translations: {
      ru: [
        "### 🌐 Syncian теперь на русском",
        "Настройки, боковая панель, команды и уведомления показываются на языке самого Obsidian. Включать ничего не нужно. Кроме русского, появились немецкий и французский.",
      ].join("\n"),
      de: [
        "### 🌐 Syncian jetzt auf Deutsch",
        "Einstellungen, Seitenleiste, Befehle und Hinweise erscheinen in der Sprache von Obsidian. Du musst nichts einschalten. Neben Deutsch gibt es jetzt auch Russisch und Französisch.",
      ].join("\n"),
      fr: [
        "### 🌐 Syncian est maintenant en français",
        "Les paramètres, la barre latérale, les commandes et les notifications suivent la langue d'Obsidian. Il n'y a rien à activer. Le russe et l'allemand sont également disponibles.",
      ].join("\n"),
    },
  },
  {
    version: "1.0.63",
    notes: [
      "### 📶 A brief network hiccup no longer fails a sync",
      "When something between your device and our server answers a request for changes with a momentary error, Syncian now asks again after a second or two instead of reporting that the sync failed.",
    ].join("\n"),
  },
  {
    version: "1.0.62",
    notes: [
      "### ⏳ No more stuck on “pulling…” after a rename on another device",
      "When a note or folder was renamed on another device, Syncian asked Obsidian to rename it here, and Obsidian could open its “Update links” question and wait for an answer, leaving the whole sync stuck. Syncian now renames it quietly and never touches the links in your other notes: the device that did the move has already sent them rewritten.",
    ].join("\n"),
  },
  {
    version: "1.0.61",
    notes: [
      "### 📁 Moving a folder no longer brings the old one back",
      "Dragging a folder in Obsidian rewrites the links inside the notes that point into it, so Syncian used to see the moved notes as brand new ones. If another device had edited the old notes in the meantime, the old paths came back next to the new ones. Syncian now recognises a note that was moved and changed, keeps it as the same note, and merges the other device's edits into it.",
    ].join("\n"),
  },
  {
    version: "1.0.60",
    notes: [
      "### 🌙 Mermaid diagrams visible on dark published sites",
      "On a published site's dark theme, a diagram drawn by newer Obsidian came out with black arrows and light boxes: nothing to read. Diagrams now carry their own colours for the light and the dark theme. Press **Update publication** to redraw the diagrams already on your site.",
    ].join("\n"),
  },
  {
    version: "1.0.59",
    notes: [
      "### 🔄 Restart reminder for synced plugins & settings",
      "When plugins, themes or settings arrive from another device, Syncian now tells you that Obsidian only loads them after a restart (or after reloading the plugin).",
      "### 📖 A clearer “Synchronize plugins & settings”",
      "The option now says what it covers: the settings folder this device uses. A device with a differently named settings folder is skipped, and hidden folders like `.trash` are never synced.",
    ].join("\n"),
  },
  {
    version: "1.0.58",
    notes: [
      "### 🪟 Names Windows can't hold are skipped, not failed",
      "A folder or file name that ends in a dot or a space (or is a reserved name like CON or NUL) can be created on a phone but not on Windows. Syncian now skips such files on Windows instead of failing on them every sync, and lists them in the sidebar with what to do: rename them on the device where they live and they sync.",
      "### 🗑️ Delete a vault from the cloud",
      "Settings → Syncian → **Delete from the cloud…** removes the vault and its files from our servers once you type the vault's name to confirm. Your notes on this device are not touched.",
    ].join("\n"),
  },
  {
    version: "1.0.57",
    notes: [
      "### 🔑 A clearer way to log in",
      "Logging in on a new device now starts with a choice: **Telegram** or **Email**. Each shows two numbered steps, get a code and paste it, with the field named for where the code comes from. The bot button opens the bot already sending you a code, and a Telegram code pasted in the email tab moves to the right place by itself.",
    ].join("\n"),
  },
  {
    version: "1.0.55",
    notes: [
      "### 🌍 Choose where Syncian connects",
      "Settings → Syncian now has a **Server location** menu: Automatic (the default, which switches to the Russia mirror by itself if obsyncian.com is blocked), Worldwide, Russia, or a custom server of your own. No more typing an address. If you had set the mirror address before, it shows as Russia.",
    ].join("\n"),
  },
  {
    version: "1.0.54",
    notes: [
      "### 🔎 See what isn't syncing, and why",
      "The Syncian sidebar now lists the files that can't sync right now, with the reason and what to do about it, and it stays there until the problem is gone. The status line says “synced · 3 not synced” instead of just “synced”.",
      "### 📋 Copy report for support",
      "One button copies a report you can paste to support: version, platform and the problem files by name. Only you send the names; Syncian itself only reports general traits of a failing file (a hidden folder, a long path, the file type), never its name.",
    ].join("\n"),
  },
  {
    version: "1.0.53",
    notes: [
      "### 📱 Phone and computer with different settings folders",
      "If one device keeps its Obsidian settings in a differently named folder (the “Override config folder” option, e.g. `.obsidian_mob` on a phone), the other device no longer fails every sync trying to write it. Those files are simply skipped; your notes and each device's own settings sync as before.",
    ].join("\n"),
  },
  {
    version: "1.0.52",
    notes: [
      "### 🛡️ Sturdier downloads",
      "A file that reaches you damaged or swapped on the way (a Wi-Fi sign-in page, a filter) is no longer written into your note: Syncian notices and fetches it again. One unreadable record on the server no longer holds up the rest of your sync.",
      "### 🔑 Wrong passphrase, one notice",
      "If a vault's passphrase is missing or wrong, Syncian now says so once and waits, instead of retrying and reporting on every sync. Fix it in Settings → Syncian and syncing resumes.",
    ].join("\n"),
  },
  {
    version: "1.0.51",
    notes: [
      "### 🔠 Capital letters on Android, part two",
      "Some Android phones still showed “File already exists” when a file was spelled with different capital letters on another device. Syncian now updates the copy already on the phone instead.",
    ].join("\n"),
  },
  {
    version: "1.0.50",
    notes: [
      "### 🔠 No more “File already exists” over capital letters",
      "Windows, Android and Mac treat `Photo/note.md` and `photo/note.md` as one file. When your devices spell a name differently, Syncian now keeps them in step instead of failing and uploading a second copy. If two copies are already in the cloud, the sidebar names them so you can keep one.",
      "### 🔎 Errors say which file",
      "A file that fails to download is now named in the sidebar. The name stays on your device: it is removed from error reports.",
    ].join("\n"),
  },
  {
    version: "1.0.49",
    notes: [
      "### 🌙 Mermaid diagrams readable on dark sites",
      "On a published site's dark theme, a Mermaid diagram's lines, arrows and edge labels now come out light enough to see. Republish your site to redraw the diagrams already on it.",
    ].join("\n"),
  },
  {
    version: "1.0.47",
    notes: [
      "### 📶 Calmer on shaky mobile connections",
      "When the connection drops mid-sync on a phone or tablet, Syncian now treats it as “offline for a moment”, not as a failed sync: no error, and everything left over goes up on the next sync once you're back online.",
    ].join("\n"),
  },
  {
    version: "1.0.46",
    notes: [
      "### 🌐 Connects even where obsyncian.com is blocked",
      "On networks that block obsyncian.com, Syncian now switches to the ru.obsyncian.com mirror by itself and keeps using it on this device: no more login codes that never connect, and no server address to type in. A server address you set yourself is left as it is.",
    ].join("\n"),
  },
  {
    version: "1.0.45",
    notes: [
      "### 📦 node_modules folders stay out of sync",
      "If your vault holds a code project, its `node_modules` folder — often tens of thousands of files that `npm install` recreates anywhere — is no longer uploaded. Anything already synced is left alone. Want them in the cloud anyway? Turn off **Skip node_modules folders** in settings.",
      "### 🔎 “Checking”, not “pushing”",
      "While Syncian looks through your vault for changes, the status now says **checking 120/400** — it was never uploading all of them, only the files that changed. A file the server kept refusing no longer gets re-sent on every sync.",
      "### 💳 Your plan, in settings",
      "Settings now show when a free trial ends, with a button to choose a plan on your account page.",
    ].join("\n"),
  },
  {
    version: "1.0.44",
    notes: [
      "### 📖 Let readers try the first chapters of a private site",
      "Add `public: true` to a note's properties and republish: on a private site, that note opens to everyone, no request needed. The other notes stay in the list, blurred, and a click on one opens the request form right on the page — with your question from PUBLISH.md. Approving a reader opens the whole site, as before.",
    ].join("\n"),
  },
  {
    version: "1.0.43",
    notes: [
      "### 📁 Each site can have its own PUBLISH.md",
      "Several sites in one vault? Put a **PUBLISH.md** in a site's own folder, and Publish uses it for that site instead of the one at the top of the vault — cover, link preview and request question included. The top one stays as the fallback.",
    ].join("\n"),
  },
  {
    version: "1.0.42",
    notes: [
      "### ⚠️ A heads-up when two sync tools share a vault",
      "If your vault folder is also synced by iCloud Drive (including Desktop & Documents), Dropbox, Syncthing or Git, the two tools fight over every edit — that's where duplicated text and `<<<<<<<` conflict markers come from. Syncian now notices this and tells you, in a notice and in its sidebar. The fix is to keep the vault in a folder only Syncian syncs.",
    ].join("\n"),
  },
  {
    version: "1.0.41",
    notes: [
      "### ✍️ No more conflict markers in a note you're typing",
      "On a shaky connection, Syncian could mistake its own earlier save of a note for an edit from another device and wrap your text in `<<<<<<<` conflict markers — sometimes several times over. It now recognises its own saves, and a sentence that was simply typed further is never treated as a conflict. If a note already has such markers, delete them by hand once.",
    ].join("\n"),
  },
  {
    version: "1.0.40",
    notes: [
      "### 📣 Tell readers what's inside a private site",
      "Put a note named **PUBLISH.md** at the top of your vault, and Publish shows it on your private site's sign-in page: the first image as a cover, lists as feature cards and steps, a quote, questions — and `![[a note]]` as a preview of that note. It's plain markdown; no special syntax to learn.",
    ].join("\n"),
  },
  {
    version: "1.0.39",
    notes: [
      "### 🛡️ Safer \"missing files\" check",
      "A note that's still on this device but that Obsidian hasn't picked up yet is no longer counted as deleted, so it can't be removed from your other devices by mistake.",
    ].join("\n"),
  },
  {
    version: "1.0.38",
    notes: [
      "### 🧭 A clear message when a vault's cloud copy is gone",
      "If the cloud copy of a vault no longer exists — you deleted the vault from the bot or another device, or it was removed after a plan ended — Syncian used to show a sync error every few minutes. It now says so once, leaves **every note on this device untouched**, and unlinks the vault. To sync again, open **Settings → Syncian** and create the vault again: your notes upload from this device.",
    ].join("\n"),
  },
  {
    version: "1.0.37",
    notes: [
      "### 🔁 Notes with ? or : in their names keep syncing",
      "A note whose name contains a character like **?** or **:** (possible on Mac, iPhone and Linux) could stop syncing once it was edited on two devices: every upload was turned away and Syncian kept retrying in the background. Such notes now pull, merge and upload like any other, as long as the file already exists on the device.",
    ].join("\n"),
  },
  {
    version: "1.0.36",
    notes: [
      "### ⚡ Faster site updates with diagrams",
      "Unchanged Mermaid diagrams are no longer uploaded again every time you press **Update publication** — only what actually changed goes up. The first update after installing this re-sends diagrams once; after that they're skipped.",
    ].join("\n"),
  },
  {
    version: "1.0.35",
    notes: [
      "### ✏️ See what changed before you update a site",
      "In **Choose notes…**, notes you've edited since the site was last updated are marked **edited**, and ticked notes that aren't on the site yet are marked **new**. Folders show how many changed inside, and the site card sums it up, so you know what **Update publication** will refresh.",
    ].join("\n"),
  },
  {
    version: "1.0.34",
    notes: [
      "### 🧩 No more stuck files",
      "A file that stopped syncing after its folder was excluded and included again, or after config sync was switched off and back on, now catches up by itself: Syncian fetches the newer version, merges it with your edits and uploads the result.",
    ].join("\n"),
  },
  {
    version: "1.0.33",
    notes: [
      "### 🔁 Steadier uploads",
      "When our storage provider has a brief hiccup, Syncian now quietly tries the upload or download again a couple of times instead of giving up and showing an error. A sync that loses a cycle or two to sleep or flaky Wi-Fi no longer counts as a connection problem.",
    ].join("\n"),
  },
  {
    version: "1.0.32",
    notes: [
      "### 🚪 Log out frees the device",
      "**Log out** now signs this device out of your account on our side too, so it no longer shows among your devices. To see every device signed in to your account, or sign one out remotely, send **/devices** to the bot.",
    ].join("\n"),
  },
  {
    version: "1.0.31",
    notes: [
      "### ✎ Excalidraw boards as pages",
      "Boards now show up in the Publish picker next to your notes. Tick one and it becomes a page of its own on your site — the board, full width, read-only, with zoom and full screen. A link to a board in a note leads to its page; embedding it still shows it inline.",
    ].join("\n"),
  },
  {
    version: "1.0.30",
    notes: [
      "### 📊 Diagrams on your published sites",
      "Mermaid diagrams and Excalidraw boards in your notes now appear on Obsyncian Publish pages. Mermaid is drawn in the site's light and dark themes; boards open in the real Excalidraw viewer, read-only. Both can be zoomed and opened full screen.",
    ].join("\n"),
  },
  {
    version: "1.0.27",
    notes: [
      "### 🔐 Encrypt an existing vault",
      "**Settings → Syncian → Encrypt this vault** turns on end-to-end encryption for a vault you already sync, in one step: it's copied once, encrypted on this device, and the readable copy on our servers is deleted. Your other devices simply ask for the passphrase.",
      "",
      "### 🔁 Change your passphrase",
      "Already encrypted? **Change passphrase** re-encrypts the vault under a new one, the same way.",
      "",
      "### 🛡️ Stronger passphrases for new vaults",
      "A new passphrase now needs at least 12 characters — four random words make a strong one that's easy to type.",
    ].join("\n"),
  },
  {
    version: "1.0.26",
    notes: [
      "### ▶️ Sync resumes by itself after you pay",
      "If sync was paused because your account had no active plan, Syncian now notices when you've picked one and carries on by itself — no need to find the “Sync now” button.",
      "",
      "### 🔑 Clear message when you're signed out",
      "If this device gets signed out of your account, Syncian now says so once and asks you to log in again, instead of quietly failing every few minutes. Logging back in and picking your vault carries on where you left off.",
    ].join("\n"),
  },
  {
    version: "1.0.25",
    notes: [
      "### 📶 Calmer about lost connections",
      "If your device sleeps or the network drops in the middle of a sync, Syncian no longer shows a list of red errors. It notes what's left to transfer and finishes it as soon as you're back online — or back from sleep — instead of waiting for the next sync interval.",
    ].join("\n"),
  },
  {
    version: "1.0.24",
    notes: [
      "### 🛠️ Under-the-hood update",
      "Syncian now transfers your files through Obsidian's own network layer, as Obsidian's plugin review recommends. Nothing changes in how sync works.",
    ].join("\n"),
  },
  {
    version: "1.0.23",
    notes: [
      "### 🛠️ Back in the plugin directory",
      "A maintenance release: Syncian now declares the Obsidian version it actually needs (1.8.7 or newer), which puts it back in the community plugin list. Nothing changes in how sync works.",
    ].join("\n"),
  },
  {
    version: "1.0.22",
    notes: [
      "### 💻 Two computers, one vault name — no more logging each other out",
      "If two of your computers had a vault folder with the same name, logging in on one of them logged the other one out. Each device now gets its own short ID in its name, so they stay connected side by side.",
    ].join("\n"),
  },
  {
    version: "1.0.21",
    notes: [
      "### 📲 Adding a device is clearer",
      "On a new device, Syncian now lists the vaults you already sync and puts them first, so you can join the right one in a click. Creating a new vault is still there, below, for when you really want a separate one.",
      "",
      "If you do press \u201cCreate vault\u201d and your plan has no room for another, Syncian now tells you how to sync an existing vault instead of showing a bare error.",
    ].join("\n"),
  },
  {
    version: "1.0.20",
    notes: [
      "### 🔒 Error reports no longer include file names",
      "If you leave anonymous error reports on, they now replace every file name with `<file>` before leaving your device. Earlier versions could include a note's path in a sync error. Your notes' contents were never included.",
      "",
      "### 🤝 Fewer false alarms",
      "When another device saves the same note a moment before this one, Syncian waits for the next sync and merges, as before — but it no longer counts that as an error.",
    ].join("\n"),
  },
  {
    version: "1.0.19",
    notes: [
      "### 🔀 Far fewer conflict files",
      "Syncian now merges much more on its own. Adding to the same list on two devices keeps both additions. Edits to different sentences of one paragraph merge word by word. The same daily note created on two devices becomes one note instead of a `(conflict …)` copy. Only edits to the very same words still ask for your attention.",
      "",
      "### 📁 Renames stay renames",
      "Renaming or moving a note (or a whole folder) no longer re-uploads it, and a rename on one device plus an edit on another ends up as one renamed, edited note. This switches on by itself once all devices on the vault have updated.",
      "",
      "### ⚡ Faster, and close to instant",
      "Changes now reach your other devices within a second or two instead of waiting for the next sync interval, and large vaults upload many times faster.",
      "",
      "### 🛡️ Safer",
      "A download that fails is retried instead of being skipped. An edit saved in the middle of a sync is no longer missed. And if a large part of your vault suddenly looks deleted on this device, Syncian asks before deleting anything on the server — with a one-click way to restore the files instead.",
      "",
      "### 🧩 Settings sync without the clutter",
      "With plugin & settings sync on, settings changed on two devices are merged key by key rather than leaving conflict copies in your config folder.",
    ].join("\n"),
  },
  {
    version: "1.0.18",
    notes: [
      "### 🔁 Logging out no longer means starting over",
      "Logging out, unlinking, or re-linking the **same** vault now picks up where you left off. Before, it reset the sync index while your notes stayed on disk — so the next sync treated every file as brand new and left a pile of `(conflict …)` copies behind, even with auto-merge on. Linking a *different* vault still resets, as it should.",
      "",
      "### 💬 Telegram login is easier to find",
      "The **Telegram code** field now appears on its own when you open Settings — no button press needed. And if you paste a bot code like `K3-482910` into the email login box by mistake, Syncian tells you where it actually goes instead of failing with a confusing error.",
    ].join("\n"),
  },
  {
    version: "1.0.16",
    notes: [
      "### 🚫 Out of storage? Sync now pauses cleanly",
      "When your vault runs out of storage, Syncian pauses auto-sync instead of silently retrying every file, every cycle. You'll get a clear heads-up (and a message from the bot on how to add space). Once you've freed up room or upgraded, just press **Sync now** to pick up where you left off.",
    ].join("\n"),
  },
  {
    version: "1.0.13",
    notes: [
      "### 🔀 Auto-merge for concurrent edits",
      "Edit the same note on two devices and Syncian now merges non-overlapping changes into one file, instead of leaving a `(conflict)` copy. Overlapping edits still get a conflict copy, so nothing is ever lost.",
      "",
      "### 🧩 Sync plugins & settings (optional)",
      "New toggle in **Settings → Syncian**: sync your Obsidian config folder — plugins, themes, snippets, settings — across your devices, through the same end-to-end encryption. Off by default; your login and passphrase are never uploaded.",
      "",
      "### 📝 Release notes after updates",
      "This popup. A short summary of what changed after each update. Turn it off in **Settings → Syncian**, or reopen it any time with the **“Syncian: What's new”** command.",
    ].join("\n"),
  },
];

// Numeric semver-ish compare: -1 if a<b, 0 if equal, 1 if a>b.
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

// Notes for versions newer than `from`, up to and including `to`, newest first.
export function notesSince(from: string, to: string): ReleaseNote[] {
  return RELEASE_NOTES
    .filter((r) => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0)
    .sort((x, y) => compareVersions(y.version, x.version));
}

// Notes for one version — used by the "What's new" command. Falls back to the
// latest entry if this exact version has none, so the command is never empty.
export function notesFor(version: string): ReleaseNote[] {
  const exact = RELEASE_NOTES.find((r) => r.version === version);
  return exact ? [exact] : RELEASE_NOTES.slice(0, 1);
}

export class WhatsNewModal extends Modal {
  constructor(private plugin: Plugin, private entries: ReleaseNote[]) {
    super(plugin.app);
  }

  // MarkdownRenderer.render needs a Component to scope the lifecycle of
  // whatever it registers (internal-link hover previews, embeds, etc.) —
  // passing the plugin itself would tie those to the whole Obsidian session
  // instead of this modal, leaking them on every open. This one lives and
  // dies with the modal.
  private renderScope = new Component();

  onOpen(): void {
    this.renderScope.load();
    const { contentEl, titleEl, modalEl } = this;
    modalEl.addClass("obsync-whatsnew-modal");

    // Built into Obsidian's own title bar (correct alignment with the built-in
    // close button for free) — just dress it up with a small brand badge.
    titleEl.empty();
    const icon = titleEl.createSpan({ cls: "obsync-whatsnew-title-icon" });
    setIcon(icon, "gem");
    titleEl.createSpan({ text: `Syncian ${this.plugin.manifest.version}` });

    contentEl.createEl("p", { cls: "obsync-whatsnew-subtitle", text: t("What's new") });
    contentEl.createEl("p", {
      cls: "obsync-whatsnew-hint",
      text: t("You'll see a short summary like this after each update — turn it off any time in Settings → Syncian, or reopen it with the “Syncian: What's new” command."),
    });
    contentEl.createEl("hr", { cls: "obsync-whatsnew-divider" });

    const notes = contentEl.createDiv({ cls: "obsync-whatsnew-notes" });
    for (const entry of this.entries) {
      const section = notes.createDiv();
      // Only label versions when several are shown at once (e.g. a user who
      // skipped a couple of releases) — otherwise the title already says it.
      if (this.entries.length > 1) section.createDiv({ cls: "obsync-whatsnew-pill", text: entry.version });
      void MarkdownRenderer.render(this.app, notesText(entry), section, "", this.renderScope);
    }

    contentEl.createEl("hr", { cls: "obsync-whatsnew-divider" });
    const footer = contentEl.createDiv({ cls: "obsync-whatsnew-footer" });
    footer.createSpan({ cls: "obsync-whatsnew-footer-hint", text: "obsyncian.com" });
    footer.createEl("button", { text: t("Got it"), cls: "mod-cta" }).onclick = () => this.close();
  }

  onClose(): void {
    this.renderScope.unload();
    this.titleEl.empty();
    this.contentEl.empty();
  }
}
