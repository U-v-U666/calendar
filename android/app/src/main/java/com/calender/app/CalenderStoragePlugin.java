package com.calender.app;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONObject;

/** Local-only, transactionally committed snapshots. No external storage permission. */
@CapacitorPlugin(name = "CalenderStorage")
public class CalenderStoragePlugin extends Plugin {
    private SQLiteOpenHelper helper;
    private static final int CHUNK_SIZE = 16000;
    private static final int MAX_BYTES = 32 * 1024 * 1024;

    @Override public void load() {
        helper = new SQLiteOpenHelper(getContext(), "calender.db", null, 1) {
            @Override public void onCreate(SQLiteDatabase db) {
                db.execSQL("CREATE TABLE snapshot_chunks (position INTEGER PRIMARY KEY, content TEXT NOT NULL)");
                db.execSQL("CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL)");
                db.execSQL("INSERT INTO metadata VALUES (1, 0)");
            }
            @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
                throw new IllegalStateException("不支持的数据库升级版本");
            }
        };
    }

    private long revision(SQLiteDatabase db) {
        try (Cursor cursor = db.rawQuery("SELECT revision FROM metadata WHERE id = 1", null)) {
            if (!cursor.moveToFirst()) throw new IllegalStateException("数据库版本信息缺失");
            return cursor.getLong(0);
        }
    }

    @PluginMethod public synchronized void read(PluginCall call) {
        try {
            SQLiteDatabase db = helper.getReadableDatabase();
            JSObject result = new JSObject();
            db.beginTransaction();
            try {
                long current = revision(db);
                StringBuilder data = new StringBuilder();
                try (Cursor cursor = db.rawQuery("SELECT content FROM snapshot_chunks ORDER BY position", null)) {
                    while (cursor.moveToNext()) data.append(cursor.getString(0));
                }
                result.put("revision", current);
                result.put("data", current == 0 ? JSONObject.NULL : data.toString());
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
            call.resolve(result);
        } catch (Exception error) { call.reject("无法读取本地数据库，原数据已保留。", error); }
    }

    @PluginMethod public synchronized void commit(PluginCall call) {
        String data = call.getString("data");
        Object rawRevision = call.getData().opt("expectedRevision");
        double revisionNumber = rawRevision instanceof Number ? ((Number) rawRevision).doubleValue() : -1;
        if (data == null || !Double.isFinite(revisionNumber) || revisionNumber < 0 ||
            revisionNumber != Math.rint(revisionNumber) || revisionNumber >= 9007199254740991D ||
            data.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
            call.reject("保存数据格式或大小无效。");
            return;
        }
        long expected = (long) revisionNumber;
        try {
            JSONObject document = new JSONObject(data);
            if (!"calender-mobile".equals(document.getString("format")) || (document.getInt("version") != 1 && document.getInt("version") != 2)) {
                call.reject("不支持的数据版本。");
                return;
            }
            SQLiteDatabase db = helper.getWritableDatabase();
            long next;
            db.beginTransaction();
            try {
                if (revision(db) != expected) throw new IllegalStateException("数据已改变，请重新打开应用后重试。");
                db.delete("snapshot_chunks", null, null);
                for (int offset = 0, position = 0; offset < data.length(); position++) {
                    int end = Math.min(data.length(), offset + CHUNK_SIZE);
                    if (end < data.length() && Character.isHighSurrogate(data.charAt(end - 1))) end--;
                    ContentValues chunk = new ContentValues();
                    chunk.put("position", position);
                    chunk.put("content", data.substring(offset, end));
                    db.insertOrThrow("snapshot_chunks", null, chunk);
                    offset = end;
                }
                next = expected + 1;
                ContentValues metadata = new ContentValues();
                metadata.put("revision", next);
                db.update("metadata", metadata, "id = 1", null);
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
            call.resolve(new JSObject().put("revision", next));
        } catch (Exception error) { call.reject("保存失败，原数据已保留。请检查存储空间或重新打开应用。", error); }
    }

    @Override protected synchronized void handleOnDestroy() {
        if (helper != null) helper.close();
    }

    @PluginMethod public void exportBackup(PluginCall call) {
        String data = call.getString("data");
        if (data == null || data.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
            call.reject("备份数据过大或格式无效。");
            return;
        }
        File staged = null;
        try {
            String token = UUID.randomUUID().toString();
            staged = new File(getContext().getCacheDir(), "calender-export-" + token + ".json");
            try (FileOutputStream output = new FileOutputStream(staged)) {
                output.write(data.getBytes(StandardCharsets.UTF_8));
            }
            // Saved plugin calls travel through an Android Bundle. Keep the large
            // payload on disk so rotation/process restoration cannot exceed its limit.
            call.getData().remove("data");
            call.getData().put("backupToken", token);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/json");
            intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "Calender-backup.json"));
            startActivityForResult(call, intent, "backupCreated");
        } catch (Exception error) {
            if (staged != null) staged.delete();
            call.reject("无法准备导出文件，请检查存储空间后重试。", error);
        }
    }

    @ActivityCallback private void backupCreated(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String token = call.getString("backupToken", "");
        if (!token.matches("[a-f0-9-]{36}")) { call.reject("备份会话已失效，请重新导出。"); return; }
        File staged = new File(getContext().getCacheDir(), "calender-export-" + token + ".json");
        Intent intent = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || intent == null || intent.getData() == null) {
            staged.delete();
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        try (FileInputStream input = new FileInputStream(staged);
             OutputStream output = getContext().getContentResolver().openOutputStream(intent.getData(), "wt")) {
            if (output == null) throw new IllegalStateException("无法写入文件");
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            output.flush();
            call.resolve(new JSObject().put("saved", true));
        } catch (Exception error) { call.reject("无法导出备份，请选择其他位置后重试。", error); }
        finally { staged.delete(); }
    }
}
