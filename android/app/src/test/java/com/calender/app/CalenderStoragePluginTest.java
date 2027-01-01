package com.calender.app;

import static org.junit.Assert.*;
import android.content.Context;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.database.sqlite.SQLiteDatabase;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.List;
import java.io.File;
import java.nio.file.Files;
import java.lang.reflect.Method;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, manifest = Config.NONE)
public class CalenderStoragePluginTest {
    private Context context;
    private final List<TestStorage> opened = new ArrayList<>();

    private static class TestStorage extends CalenderStoragePlugin {
        private final Context context;
        Intent picker;
        TestStorage(Context context) { this.context = context; }
        @Override public Context getContext() { return context; }
        @Override public void startActivityForResult(PluginCall call, Intent intent, String callbackName) { picker = intent; }
        void close() { handleOnDestroy(); }
    }

    private static class Call extends PluginCall {
        JSObject result;
        String error;
        Call(JSObject args) { super(null, "CalenderStorage", "test", "test", args); }
        @Override public void resolve(JSObject value) { result = value; }
        @Override public void reject(String message, String code, Exception cause, JSObject details) { error = message; }
    }

    @Before public void setUp() {
        context = RuntimeEnvironment.getApplication();
        context.deleteDatabase("calender.db");
    }
    @After public void tearDown() {
        for (TestStorage storage : opened) storage.close();
        context.deleteDatabase("calender.db");
    }
    private TestStorage open() {
        TestStorage storage = new TestStorage(context);
        storage.load();
        opened.add(storage);
        return storage;
    }
    private Call read(TestStorage storage) {
        Call call = new Call(new JSObject());
        storage.read(call);
        assertNull(call.error);
        assertNotNull(call.result);
        return call;
    }
    private String document(String title) throws Exception {
        return new JSObject().put("format", "calender-mobile").put("version", 1).put("title", title).toString();
    }
    private Call commit(TestStorage storage, String data, int revision) throws Exception {
        // Parsing actual bridge JSON produces Integer for small JavaScript numbers.
        JSObject args = new JSObject("{\"expectedRevision\":" + revision + "}");
        args.put("data", data);
        Call call = new Call(args);
        storage.commit(call);
        return call;
    }

    @Test public void bridgeNumbersSaveAndSurviveReopening() throws Exception {
        TestStorage storage = open();
        assertTrue(read(storage).result.isNull("data"));
        String data = document("离线日程与任务");
        Call committed = commit(storage, data, 0);
        assertNull(committed.error);
        assertEquals(1, committed.result.getLong("revision"));
        storage.close();
        Call reopened = read(open());
        assertEquals(data, reopened.result.getString("data"));
        assertEquals(1, reopened.result.getLong("revision"));
    }

    @Test public void staleAndInvalidWritesKeepExistingData() throws Exception {
        TestStorage storage = open();
        String data = document("保留");
        assertNull(commit(storage, data, 0).error);
        assertNotNull(commit(storage, document("不能覆盖"), 0).error);
        assertNotNull(commit(storage, "{invalid", 1).error);
        Call invalidRevision = new Call(new JSObject().put("data", data).put("expectedRevision", 1.5));
        storage.commit(invalidRevision);
        assertNotNull(invalidRevision.error);
        assertEquals(data, read(storage).result.getString("data"));
        assertEquals(1, read(storage).result.getLong("revision"));
    }

    @Test public void v2SnapshotPreservesSyncMetadataAndRejectsFutureVersions() throws Exception {
        TestStorage storage = open();
        String data = new JSObject().put("format", "calender-mobile").put("version", 2)
            .put("sync", new JSObject().put("deviceId", "test-device")).toString();
        assertNull(commit(storage, data, 0).error);
        storage.close();
        TestStorage reopened = open();
        assertEquals(data, read(reopened).result.getString("data"));
        assertNotNull(commit(reopened, data.replace("\"version\":2", "\"version\":99"), 1).error);
        assertEquals(data, read(reopened).result.getString("data"));
    }

    @Test public void multiMegabyteUnicodeSnapshotsDoNotExceedCursorWindowRows() throws Exception {
        TestStorage storage = open();
        String data = document("字🚀".repeat(600000));
        assertNull(commit(storage, data, 0).error);
        assertEquals(data, read(storage).result.getString("data"));
    }

    @Test public void failureHalfwayThroughChunkWriteRollsBackDataAndRevision() throws Exception {
        TestStorage storage = open();
        String original = document("事务前的数据");
        assertNull(commit(storage, original, 0).error);
        try (SQLiteDatabase db = context.openOrCreateDatabase("calender.db", 0, null)) {
            db.execSQL("CREATE TRIGGER fail_chunk BEFORE INSERT ON snapshot_chunks WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END");
        }
        assertNotNull(commit(storage, document("新数据".repeat(20000)), 1).error);
        assertEquals(original, read(storage).result.getString("data"));
        assertEquals(1, read(storage).result.getLong("revision"));
    }

    private void finishExport(TestStorage storage, Call call, ActivityResult result) throws Exception {
        Method callback = CalenderStoragePlugin.class.getDeclaredMethod("backupCreated", PluginCall.class, ActivityResult.class);
        callback.setAccessible(true);
        callback.invoke(storage, call, result);
    }

    @Test public void largeExportSurvivesPickerRestorationWithoutLargeBundle() throws Exception {
        TestStorage storage = open();
        String data = document("离线备份🚀".repeat(150000));
        Call call = new Call(new JSObject().put("data", data).put("name", "Calender.json"));
        storage.exportBackup(call);
        assertNull(call.error);
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, storage.picker.getAction());
        assertFalse(call.getData().has("data"));
        assertTrue(call.getData().toString().length() < 200);
        File staged = new File(context.getCacheDir(), "calender-export-" + call.getString("backupToken") + ".json");
        assertTrue(staged.exists());
        File output = new File(context.getCacheDir(), "export-result.json");
        Call restored = new Call(new JSObject(call.getData().toString()));
        finishExport(open(), restored, new ActivityResult(Activity.RESULT_OK, new Intent().setData(Uri.fromFile(output))));
        assertNull(restored.error);
        assertTrue(restored.result.getBoolean("saved"));
        assertEquals(data, Files.readString(output.toPath()));
        assertFalse(staged.exists());
        output.delete();
    }

    @Test public void canceledExportRemovesStagingAndLeavesDatabaseUntouched() throws Exception {
        TestStorage storage = open();
        String data = document("原数据");
        assertNull(commit(storage, data, 0).error);
        Call call = new Call(new JSObject().put("data", data));
        storage.exportBackup(call);
        assertNull(call.error);
        File staged = new File(context.getCacheDir(), "calender-export-" + call.getString("backupToken") + ".json");
        finishExport(storage, call, new ActivityResult(Activity.RESULT_CANCELED, null));
        assertFalse(call.result.getBoolean("saved"));
        assertFalse(staged.exists());
        assertEquals(data, read(storage).result.getString("data"));
    }
}
