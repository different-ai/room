// macOS entry point. The first frame is a local reading, never an instruction
// to the archive engine. All operations and the interactive UI run in JS.
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <sqlite3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static int read_record(int dir, const char *file, char *data, size_t capacity, struct stat *st) {
    int fd = openat(dir, file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return 0;
    int ok = !fstat(fd,st) && S_ISREG(st->st_mode) && st->st_uid == getuid() &&
        st->st_size > 0 && (size_t)st->st_size < capacity && read(fd,data,st->st_size) == st->st_size;
    close(fd);
    return ok ? (int)st->st_size : 0;
}

// Only display bounded numeric fields and printable budget labels from a
// recent scan. The interactive renderer replaces them with fresh measurements.
static void previous(sqlite3 *db, int dir, time_t since, int folders) {
    char data[65536];
    struct stat st;
    int n=read_record(dir, folders ? "display-folders.json" : "display-archive.json",data,sizeof data,&st);
    if (!n || st.st_mtime < since || time(NULL)-st.st_mtime > (folders ? 86400 : 900)) return;
    sqlite3_stmt *q=NULL;
    const char *sql=folders ?
        "SELECT json_extract(value,'$.name'),json_extract(value,'$.used'),json_extract(value,'$.limit') "
        "FROM json_each(?1,'$.data') LIMIT 3" :
        "SELECT json_extract(?1,'$.data.breakdown.recent'),json_extract(?1,'$.data.breakdown.offline'),"
        "json_extract(?1,'$.data.transfers.offDisk'),json_extract(?1,'$.data.transfers.bytes') "
        "WHERE json_extract(?1,'$.data.count')=0";
    if (sqlite3_prepare_v2(db,sql,-1,&q,NULL)!=SQLITE_OK) return;
    sqlite3_bind_text(q,1,data,n,SQLITE_STATIC);
    if (folders) printf("\r\n  Folder budgets  ·  last measured\r\n");
    while (sqlite3_step(q)==SQLITE_ROW) {
        if (folders) {
            const char *name=(const char *)sqlite3_column_text(q,0);
            double used=sqlite3_column_double(q,1)/1e9, limit=sqlite3_column_double(q,2)/1e9;
            if (!name || limit<=0 || used<0 || sqlite3_column_type(q,1)==SQLITE_NULL) continue;
            size_t len=strlen(name);
            if (!len || len>24) continue;
            size_t i=0;
            while (i<len && (unsigned char)name[i]>=32 && (unsigned char)name[i]<127) ++i;
            if (i==len) printf("  %-20.20s  %6.2f GB / %g GB   %3.0f%%\r\n",name,used,limit,100*used/limit);
        } else {
            printf("\r  %d too recent · %d not local\r\n  %d videos off disk · %.2f GB archived\r\n",
                   sqlite3_column_int(q,0),sqlite3_column_int(q,1),sqlite3_column_int(q,2),sqlite3_column_double(q,3)/1e9);
        }
    }
    sqlite3_finalize(q);
}

static int snapshot(int tui) {
    const char *home = getenv("HOME");
    struct statfs disk;
    struct stat st, config;
    char path[PATH_MAX], data[8192];
    if (!home || statfs(home, &disk) || strcmp(home, ROOM_HOME) ||
        snprintf(path, sizeof path, "%s/Library/Application Support/Room", home) >= sizeof path)
        return 0;
    int dir = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dir < 0) return 0;
    int ok = read_record(dir,"progress.json",data,sizeof data,&st) &&
        !stat(ROOM_ROOT "/room.local.ts", &config) && config.st_mtime <= st.st_mtime &&
        !stat(ROOM_HOME "/Library/LaunchAgents/local.room.monitor.plist", &config) &&
        config.st_mtime <= st.st_mtime && time(NULL) - st.st_mtime < 900 &&
        faccessat(dir, "paused-until", F_OK, 0) && faccessat(dir, "leases", F_OK, 0);
    if (!ok) {
        close(dir);
        if (!tui) return 0;
        printf("\033[?1049h\033[H\033[2J\033[1;38;2;255;193;102m  ROOM   1 Overview\033[0m\r\n\r\n"
               "  %.2f GB free now · Checking rules…\r\n",(double)disk.f_bavail*disk.f_bsize/1e9);
        fflush(stdout);
        return 1;
    }
    // Use the system JSON parser via SQLite, with no database on disk.
    sqlite3 *db = NULL;
    sqlite3_stmt *q = NULL;
    const char *sql = "SELECT json_extract(?1,'$.target'), json_extract(?1,'$.outcome'),"
        "json_extract(?1,'$.count'), json_extract(?1,'$.completed'), json_extract(?1,'$.pid'),"
        "json_extract(?1,'$.transfer.bytes'), json_extract(?1,'$.conflicts'), json_extract(?1,'$.reserved'),"
        "json_extract(?1,'$.note'),json_extract(?1,'$.transfer.folder'),json_extract(?1,'$.multiple') WHERE json_valid(?1)";
    int shown = 0;
    if (sqlite3_open(":memory:", &db) != SQLITE_OK ||
        sqlite3_prepare_v2(db, sql, -1, &q, NULL) != SQLITE_OK ||
        sqlite3_bind_text(q, 1, data, (int)st.st_size, SQLITE_STATIC) != SQLITE_OK ||
        sqlite3_step(q) != SQLITE_ROW) goto end;
    const char *outcome = (const char *)sqlite3_column_text(q, 1);
    const char *note = (const char *)sqlite3_column_text(q, 8);
    double target = sqlite3_column_double(q, 0) / 1e9;
    double freeGB = (double)disk.f_bavail * disk.f_bsize / 1e9;
    int count = sqlite3_column_int(q, 2), done = sqlite3_column_int(q, 3);
    int pid = sqlite3_column_int(q, 4), conflicts = sqlite3_column_int(q, 6);
    double bytes = sqlite3_column_double(q, 5);
    if (!outcome || !note || target <= 0 || sqlite3_column_int64(q, 7)) goto end;
    int multi=sqlite3_column_int(q,10);
    const char *folder=(const char *)sqlite3_column_text(q,9);
    if (!folder) folder="Downloads";
    if (strcmp(folder,"Downloads") && strcmp(folder,"Desktop") && strcmp(folder,"Movies") &&
        strcmp(folder,"ZIPs") && strcmp(folder,"Cap") && strcmp(folder,"Ableton")) goto end;
    int idle = !strcmp(outcome, "idle") && (!strcmp(note, "No eligible Downloads videos.") ||
        !strcmp(note,"No eligible files in active routes.")) && !count;
    int active = !strcmp(outcome, "working") && bytes > 0 && pid > 0 && !kill(pid, 0);
    if ((!idle || multi) && !tui) goto end;
    char when[16];
    time_t at = st.st_mtime;
    strftime(when, sizeof when, "%H:%M:%S", localtime(&at));
    if (tui) {
        printf("\033[?1049h\033[H\033[2J\033[1;38;2;255;193;102m  ROOM   1 Overview\033[0m\r\n");
        if (idle) printf("  0 files moving · Queue empty\r\n");
        printf("\r\n  ");
    }
    printf("%.2f GB free now · keep %.6g GB free\n", freeGB, target);
    if (tui) {
        int filled = freeGB >= target ? 100 : (int)(100 * freeGB / target);
        for (int i=0; i<100; ++i) {
            if (i%20 == 0) printf("\r\n  ");
            printf("%s", i < filled ? "\033[38;2;101;225;183m□ " : "\033[38;2;83;100;117m■ ");
        }
        printf("\033[0m\r\n\r\n  ");
    }
    if (freeGB < target) printf("%.2f GB short of target\n", target-freeGB);
    else printf("Target met\n");
    if (idle && multi) printf("\r  ○ Idle   Enabled folders → iCloud Drive/Room\n");
    else if (active || idle) printf("%s%s   %s → iCloud Drive/Room/%s\n",tui ? "\r  " : "",active ? "● Active" : "○ Idle",
        !strcmp(folder,"ZIPs")?"Downloads":folder,folder);
    if (active) printf("\r  %d of %d files moved · %.1f MB in progress\n",done,count,bytes/1e6);
    else if (idle) printf("%sNo eligible %s · %d conflict%s · checked %s\n",tui ? "\r  " : "",multi?"files":"videos",conflicts,conflicts==1 ? "" : "s",when);
    if (tui>=24 && idle && !multi) previous(db,dir,config.st_mtime,0);
    fflush(stdout);
    shown = 1;
end:
    close(dir);
    sqlite3_finalize(q);
    sqlite3_close(db);
    return shown;
}

int main(int argc, char **argv) {
    if (argc == 1 && snapshot(0)) return 0;
    if (argc == 2 && !strcmp(argv[1],"tui") && isatty(0) && isatty(1) &&
        !access(ROOM_BUN, X_OK) && !access(ROOM_ROOT "/tui.ts", R_OK)) {
        struct winsize w;
        int shown = !ioctl(1, TIOCGWINSZ, &w) && w.ws_col >= 58 && w.ws_row >= 16 && snapshot(w.ws_row);
        execl(ROOM_BUN, ROOM_BUN, ROOM_ROOT "/tui.ts", ROOM_NODE, (char *)NULL);
        if (shown) fputs("\033[?1049l",stdout);
    }
    char **args = calloc((size_t)argc+2,sizeof *args);
    if (!args) return 1;
    args[0] = ROOM_NODE;
    args[1] = ROOM_ROOT "/cli.ts";
    for (int i=1; i<argc; ++i) args[i+1]=argv[i];
    execv(ROOM_NODE,args);
    perror("room: cannot start Node");
    return 1;
}
