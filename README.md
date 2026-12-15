# Sigma Ferragens — Gestão Financeira e Operacional Integrada

Aplicativo web e desktop completo para gestão financeira, fluxo de caixa, DRE, controle bancário, estoque (LEC, ES, PP, Curva ABC), ficha técnica e automação MRP (Ordens de Produção e Compra de Insumos).

- **Acesso Web (GitHub Pages):** https://igorismael.github.io/Sigma-Ferragens/
- **Repositório GitHub:** https://github.com/IgorIsmael/Sigma-Ferragens

## Integrantes do Grupo de Trabalho
- **Ademar Junior Aquino Almeida**
- **Igor Ismael de Souza Silva**
- **Leandro José Batista**
- **Juan Santos Dionízio**

## Funcionalidades Principais
- **Menu Inicial & Dashboard Executivo:** KPIs em tempo real, gráficos interativos, filtros por Ano/Mês/Status e rankings (Top Clientes, Top Fornecedores, Top Produtos Vendidos, Banco que mais vendeu e Tipo de Pagamento).
- **Financeiro & Bancos:** Vendas com seleção do banco de entrada, Contas a Receber, Contas a Pagar com baixa por banco, saldo ao vivo acumulado mês a mês desde Jan/2024, visão consolidada ("Todos os Bancos") ou individual, Fluxo de Caixa matricial e DRE.
- **Estoque, Ficha Técnica & MRP:** Cálculo de LEC, Estoque de Segurança (ES) e Ponto de Pedido (PP) por produto e por insumo, geração automática de **Ordens de Produção (OP)** no estoque mínimo do produto acabado e **Ordens de Compra de Insumos (OC)** vinculadas ao consumo médio dos produtos acabados.
- **Modo Web e Desktop:** No navegador (GitHub Pages), os dados carregam automaticamente de `data/seed_data.json` e persistem no `localStorage`, com suporte a exportação CSV, impressão/PDF e backup/restauração JSON. Para executar no desktop (Electron): `npm install && npm start`.
