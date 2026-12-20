package com.rainfallstudio.remote;

public final class SmsAlertRulesTest {
    private static void expect(SmsAlertRules.Category expected, String body, String[] rules) {
        if (SmsAlertRules.match(body, rules) != expected) throw new AssertionError("Unexpected rule match");
    }

    public static void main(String[] arguments) {
        String[] rules = {"驿站, 已签收", "停水\n电梯维保", "OFFLINE", "读书会"};
        expect(SmsAlertRules.Category.PARCEL, "包裹已到驿站", rules);
        expect(SmsAlertRules.Category.PROPERTY, "电梯维保通知", rules);
        expect(SmsAlertRules.Category.DEVICE, "Device offline", rules);
        expect(SmsAlertRules.Category.OTHER, "本周读书会时间调整", rules);
        expect(null, "驿站登录验证码 123456", rules);
        expect(null, "本周图书馆开放", rules);
        expect(null, "任意测试短信", new String[] {" , ", "", "", "测"});
    }
}
