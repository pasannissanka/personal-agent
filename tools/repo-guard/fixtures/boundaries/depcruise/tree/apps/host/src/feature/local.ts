// expect: none
// Control: an app importing its own files is not app-to-app (C-24-no-app-to-app uses a back-reference).
import "../store/db.ts";
