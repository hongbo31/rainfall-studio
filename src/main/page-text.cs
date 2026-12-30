using System;
using System.Text;
using System.IO;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;
using Windows.Globalization;

class PageText {
    static T Wait<T>(T operation) where T : Windows.Foundation.IAsyncInfo {
        while (operation.Status == Windows.Foundation.AsyncStatus.Started) System.Threading.Thread.Sleep(10);
        return operation;
    }

    static int Main() {
        try {
            var engine = OcrEngine.TryCreateFromLanguage(new Language("zh-Hans"))
                ?? OcrEngine.TryCreateFromUserProfileLanguages();
            if (engine == null) return 2;
            using (var stream = new InMemoryRandomAccessStream()) {
                using (var writer = new DataWriter(stream)) {
                    writer.WriteBytes(Convert.FromBase64String(Console.In.ReadToEnd()));
                    Wait(writer.StoreAsync()).GetResults();
                    writer.DetachStream();
                }
                stream.Seek(0);
                var decoder = Wait(BitmapDecoder.CreateAsync(stream)).GetResults();
                if (decoder.PixelWidth > 1600 || decoder.PixelHeight > 1600) return 3;
                using (var bitmap = Wait(decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8,
                    BitmapAlphaMode.Premultiplied)).GetResults()) {
                    var result = Wait(engine.RecognizeAsync(bitmap)).GetResults();
                    Console.OutputEncoding = new UTF8Encoding(false);
                    foreach (var line in result.Lines) {
                        if (line.Words.Count == 0) continue;
                        var bounds = line.Words[0].BoundingRect;
                        foreach (var word in line.Words) bounds.Union(word.BoundingRect);
                        Console.WriteLine("{0}\t{1}\t{2}\t{3}\t{4}", (int)bounds.X, (int)bounds.Y,
                            (int)bounds.Width, (int)bounds.Height, line.Text.Replace('\n',' ').Replace('\r',' '));
                    }
                }
            }
            return 0;
        } catch { return 1; }
    }
}
