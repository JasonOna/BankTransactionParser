# Note

* ~~First make sure you have a csv with running transactions that sync up with last values~~
  * ~~for CC, some of the uncleared transactions might not have the same values~~
* ~~Then with csv set up, you can run the app~~
* New Algorithm
  * I'm changing this up to just save all transactions to a DB. We can check:
    * amount
    * payee
    * memo
  * We really should not include any transactions that are still pending

## TODO

* Work on `cleared` is set to true when the CC Processed on is set
