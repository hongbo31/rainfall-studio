package com.rainfallstudio.remote;

import java.util.regex.Pattern;

final class SmsBody {
    static final int MAX_LENGTH = 2400;
    private static final Pattern CONTROL = Pattern.compile("[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]");
    private static final Pattern CREDENTIAL = Pattern.compile(
            "验证码|校验码|认证码|登录码|确认码|授权码|安全码|动态码|动态密码|一次性(?:代码|密码|口令)|(?:交易|支付|登录|账户|账号)密码"
                    + "|\\b(?:OTP|2FA|MFA|PIN|(?:verification|security|authentication|sign[- ]?in|access)\\s+code|passcode|password|one[- ]time\\s+(?:code|pass(?:word|code)))\\b",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private SmsBody() {}

    static boolean valid(String value) {
        return value != null && !value.trim().isEmpty() && value.length() <= MAX_LENGTH
                && !CONTROL.matcher(value).find();
    }

    static boolean alertEligible(String value) {
        return valid(value) && !CREDENTIAL.matcher(value).find();
    }
}
