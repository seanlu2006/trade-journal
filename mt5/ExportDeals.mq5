//+------------------------------------------------------------------+
//| ExportDeals.mq5                                                   |
//| 把帳戶的成交紀錄（deals）匯出成 CSV，給 Trade Journal 匯入用。       |
//| 只讀歷史紀錄、只寫一個檔案，不會下單也不會改任何設定。                |
//+------------------------------------------------------------------+
#property script_show_inputs
#property description "Export account deal history to tj_deals.csv for Trade Journal"

input datetime FromDate        = D'2020.01.01 00:00';  // 從哪一天開始匯出
input bool     UseCommonFolder = true;                 // true = 存到「共用資料夾」，比較好找

string Num(double v, int digits)
{
   return DoubleToString(v, digits);
}

void OnStart()
{
   datetime to = TimeCurrent() + 86400;
   if(!HistorySelect(FromDate, to))
   {
      Print("ExportDeals: HistorySelect 失敗，錯誤碼 ", GetLastError());
      return;
   }

   int flags = FILE_WRITE | FILE_TXT | FILE_ANSI;
   if(UseCommonFolder) flags |= FILE_COMMON;
   int h = FileOpen("tj_deals.csv", flags);
   if(h == INVALID_HANDLE)
   {
      Print("ExportDeals: 開檔失敗，錯誤碼 ", GetLastError());
      return;
   }

   // 券商伺服器時間比 UTC 快幾秒。四捨五入到 30 分鐘，避免電腦時鐘的小誤差。
   long offset = (long)(TimeTradeServer() - TimeGMT());
   offset = (long)MathRound((double)offset / 1800.0) * 1800;

   FileWriteString(h, "# server_offset_sec=" + IntegerToString(offset) + "\r\n");
   FileWriteString(h, "ticket,position_id,time,symbol,type,entry,volume,price,sl,tp,commission,swap,profit,contract_size,comment\r\n");

   int total = HistoryDealsTotal();
   int written = 0;
   for(int i = 0; i < total; i++)
   {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;

      long type = HistoryDealGetInteger(ticket, DEAL_TYPE);
      string typeStr = "other";                       // 入金、出金、調整等
      if(type == DEAL_TYPE_BUY)  typeStr = "buy";
      if(type == DEAL_TYPE_SELL) typeStr = "sell";

      long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
      string entryStr = "";
      if(entry == DEAL_ENTRY_IN)     entryStr = "in";
      if(entry == DEAL_ENTRY_OUT)    entryStr = "out";
      if(entry == DEAL_ENTRY_INOUT)  entryStr = "inout";
      if(entry == DEAL_ENTRY_OUT_BY) entryStr = "out_by";

      string symbol = HistoryDealGetString(ticket, DEAL_SYMBOL);
      int digits = 2;
      double contract = 0;
      if(symbol != "")
      {
         digits   = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
         contract = SymbolInfoDouble(symbol, SYMBOL_TRADE_CONTRACT_SIZE);
      }

      string comment = HistoryDealGetString(ticket, DEAL_COMMENT);
      StringReplace(comment, ",", " ");
      StringReplace(comment, "\"", "'");

      datetime t = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);

      string line = IntegerToString((long)ticket) + ","
                  + IntegerToString(HistoryDealGetInteger(ticket, DEAL_POSITION_ID)) + ","
                  + TimeToString(t, TIME_DATE | TIME_SECONDS) + ","
                  + symbol + ","
                  + typeStr + ","
                  + entryStr + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_VOLUME), 4) + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_PRICE), digits) + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_SL), digits) + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_TP), digits) + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_COMMISSION), 2) + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_SWAP), 2) + ","
                  + Num(HistoryDealGetDouble(ticket, DEAL_PROFIT), 2) + ","
                  + Num(contract, 2) + ","
                  + comment;
      FileWriteString(h, line + "\r\n");
      written++;
   }

   FileClose(h);
   string where = UseCommonFolder ? "共用資料夾（檔案 → 開啟共用資料夾 → Files）" : "MQL5\\Files";
   Print("ExportDeals: 已匯出 ", written, " 筆成交到 tj_deals.csv，位置：", where);
   Alert("已匯出 ", written, " 筆成交到 tj_deals.csv");
}
//+------------------------------------------------------------------+
